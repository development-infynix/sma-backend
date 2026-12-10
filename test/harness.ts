/**
 * Integration test harness (scope.md §11.2).
 *
 * Each test file gets the real Nest app wired exactly like production
 * (configureApp), backed by its own throwaway Postgres schema: migrated, seeded
 * with the demo fixtures, and dropped afterwards. Dev data in `public` is never
 * touched. Every statement the app sends through the pool is counted, for the
 * query-budget assertions.
 *
 * Connection: TEST_DATABASE_URL, else DATABASE_URL_UNPOOLED, else DATABASE_URL.
 */
import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { Test } from '@nestjs/testing';
import { Pool } from 'pg';
import request from 'supertest';
import { AppModule } from '../src/app.module.js';
import { configureApp } from '../src/app.setup.js';
import { loadLocalEnv } from '../src/db/load-env.js';
import { defaultMigrationsFolder, runMigrations } from '../src/db/migrations.js';
import { pgConfig } from '../src/db/pg-config.js';
import { seedDatabase } from '../src/db/seed/seed.js';
import { PG_POOL } from '../src/db/tokens.js';
import { loadTestPeople } from './fixture.js';

export const API = '/api/v1';
/** The frontend origin the app trusts during tests (sent on every write). */
export const ORIGIN = 'http://localhost:5173';

/** Personas from the test fixture (test/fixture.ts). */
export const PERSONAS = {
  admin: { username: 'admin', password: 'Admin@123', id: 'u_admin' },
  leela: { username: 'leela', password: 'Leela@1234', id: 'h1' },
  rahul: { username: 'rahul', password: 'Rahul@1234', id: 'c1' },
  anjali: { username: 'anjali', password: 'Anjali@1234', id: 'm1' },
  meera: { username: 'meera', password: 'Meera@1234', id: 'm4' },
  sneha: { username: 'sneha', password: 'Sneha@1234', id: 'm6' },
  fathima: { username: 'fathima', password: 'Fathima@1234', id: 'm2' },
  nisha: { username: 'nisha', password: 'Nisha@1234', id: 'st1' },
} as const;
export type Persona = keyof typeof PERSONAS;

export type TestContext = {
  app: NestFastifyApplication;
  /** supertest agent bound to the app's HTTP server. */
  http: () => ReturnType<typeof request>;
  /** Direct database access inside the test schema, for arranging and asserting state. Not counted. */
  db: Pool;
  /** SQL statements the app has sent since the last `queries.reset()`. */
  queries: { count: number; reset: () => void };
  schema: string;
  close: () => Promise<void>;
};

function connectionUrl(): string {
  loadLocalEnv();
  const url =
    process.env.TEST_DATABASE_URL || process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL;
  if (!url) {
    throw new Error('Integration tests need TEST_DATABASE_URL (or DATABASE_URL) in the environment or backend/.env.');
  }
  return url;
}

/** A pool whose every connection works inside `schema`. */
function schemaPool(url: string, schema: string, max: number): Pool {
  // Set at connection start-up, so every statement on every connection runs in the schema.
  return new Pool({ ...pgConfig({ url }), max, options: `-c search_path=${schema}` });
}

/** The committed migrations, rewritten so foreign keys point at the test schema instead of "public". */
function migrationsFor(schema: string): string {
  const dir = mkdtempSync(join(tmpdir(), 'sm-migrations-'));
  cpSync(defaultMigrationsFolder, dir, { recursive: true });
  for (const file of readdirSync(dir).filter((name) => name.endsWith('.sql'))) {
    const path = join(dir, file);
    writeFileSync(path, readFileSync(path, 'utf8').replaceAll('"public".', `"${schema}".`));
  }
  return dir;
}

export async function createTestContext(): Promise<TestContext> {
  process.env.CORS_ORIGINS = ORIGIN;
  process.env.NODE_ENV = 'test';

  const url = connectionUrl();
  const schema = `test_${randomBytes(6).toString('hex')}`;

  const db = schemaPool(url, schema, 2);
  await db.query(`create schema "${schema}"`);

  const migrationsFolder = migrationsFor(schema);
  try {
    await runMigrations(db, { migrationsFolder, migrationsSchema: schema });
  } finally {
    rmSync(migrationsFolder, { recursive: true, force: true });
  }

  const client = await db.connect();
  try {
    await client.query('begin');
    await loadTestPeople(client);
    await seedDatabase(client);
    await client.query('commit');
  } catch (error) {
    await client.query('rollback');
    throw error;
  } finally {
    client.release();
  }

  // The app's own pool, with a statement counter around query().
  const appPool = schemaPool(url, schema, 4);
  const queries = { count: 0, reset: () => { queries.count = 0; } };
  const query = appPool.query.bind(appPool);
  appPool.query = ((...args: Parameters<Pool['query']>) => {
    queries.count += 1;
    return query(...args);
  }) as Pool['query'];

  const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
    .overrideProvider(PG_POOL)
    .useValue(appPool)
    .compile();
  const app = moduleRef.createNestApplication<NestFastifyApplication>(
    new FastifyAdapter({ trustProxy: true }),
    { logger: false },
  );
  await configureApp(app);
  await app.init();
  await app.getHttpAdapter().getInstance().ready();

  return {
    app,
    http: () => request(app.getHttpServer()),
    db,
    queries,
    schema,
    close: async () => {
      try {
        await db.query(`drop schema "${schema}" cascade`);
      } finally {
        await app.close(); // also ends appPool (DatabaseLifecycle)
        await db.end();
      }
    },
  };
}

/** The `sm_session=<token>` pair from a response, for sending back as a Cookie header. */
export function sessionCookie(res: { headers: Record<string, unknown> }): string {
  const raw = res.headers['set-cookie'];
  const list: string[] = Array.isArray(raw) ? raw : typeof raw === 'string' ? [raw] : [];
  const cookie = list.find((c: string) => c.startsWith('sm_session='));
  if (!cookie) throw new Error('Response set no sm_session cookie.');
  return cookie.split(';')[0]!;
}

export async function login(ctx: TestContext, persona: Persona): Promise<string> {
  const { username, password } = PERSONAS[persona];
  const res = await ctx
    .http()
    .post(`${API}/auth/login`)
    .set('Origin', ORIGIN)
    .send({ username, password })
    .expect(200);
  return sessionCookie(res);
}

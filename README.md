# sma-backend

API for Salon Manager: sign-in, sessions, role-scoped access for admins, cluster managers and salon managers, and salon, checklist and settings data.

Built with NestJS on Fastify, PostgreSQL via `pg` and Drizzle migrations, and cookie sessions.

## Getting started

```bash
npm install
cp .env.example .env   # then fill in DATABASE_URL and the other values
npm run db:migrate
npm run db:seed        # first admin (SEED_ADMIN_PASSWORD), settings and checklists
npm run dev
```

The API listens on `http://localhost:4000/api/v1`.

## Scripts

| Command | What it does |
| --- | --- |
| `npm run dev` | Start with watch mode |
| `npm run build` / `npm start` | Build to `dist/` and run it |
| `npm test` | Unit tests (`src/**/*.spec.ts`) |
| `npm run test:int` | Integration tests (`test/*.e2e-spec.ts`): the real app against a throwaway Postgres schema per file, migrated and seeded, then dropped. Uses `TEST_DATABASE_URL`, else `DATABASE_URL_UNPOOLED`/`DATABASE_URL`; dev data is never touched |
| `npm run typecheck` | Type-check source and tests |
| `npm run verify` | The definition of green: lint, typecheck, unit, integration, build |
| `npm run lint` | Lint with Oxlint (type-aware) |
| `npm run db:generate` | Generate a migration from schema changes |
| `npm run db:migrate` | Apply migrations (development, runs the TypeScript source) |
| `npm run migrate` | Apply migrations from the compiled build (production, after `npm run build`) |
| `npm run db:seed` | Prepare a new installation: the admin account (password from `SEED_ADMIN_PASSWORD`, only when there is no admin), settings and checklists. Adds only what is missing; contains no demo people or salons |
| `npm run admin:reset-password` | Admin locked out: sets the admin's password from `ADMIN_NEW_PASSWORD`, reactivates the account, signs it out everywhere. On a deployed server use `npm run admin:reset-password:prod` (compiled build). Clear the variable afterwards |

## Deploying

Requires Node 22 or newer.

| Setting | Value |
| --- | --- |
| Build command | `npm run build` |
| Release / pre-deploy command | `npm run migrate` (applies pending migrations; safe to run on every deploy) |
| Start command | `npm start` |
| Health check | `GET /api/v1/health` |

Set the environment variables below in the host's settings; no `.env` file is needed there. Set `NODE_ENV=production`, and add the frontend's production URL to `CORS_ORIGINS`. On a new production database run `db:seed` once to create the admin; it adds only what is missing and has no demo accounts.

## Environment

See `.env.example`. Never commit `.env`.

| Variable | Purpose |
| --- | --- |
| `PORT` | HTTP port (default 4000) |
| `CORS_ORIGINS` | Comma-separated frontend origins allowed to call the API. Requests that change data must come from one of these. |
| `SESSION_COOKIE_NAME` | Session cookie name (default `sm_session`) |
| `DATABASE_URL` / `DATABASE_URL_UNPOOLED` | PostgreSQL connection strings: pooled for the app, direct for migrations and seeding. If only `DATABASE_URL` is set, it is used for both. |
| `AWS_*`, `S3_BUCKET` | Object storage settings |
| `NODE_ENV` | `production` marks the session cookie `Secure` (HTTPS only) |

## Auth

- `POST /api/v1/auth/login` checks the bcrypt password hash and sets an `HttpOnly; SameSite=Lax` session cookie. Only a SHA-256 hash of the session token is stored.
- Sessions end after 12 hours, after 4 hours idle, or when the account is disabled. `POST /api/v1/auth/logout` deletes the session. `POST /api/v1/auth/password` changes your own password (needs the current one) and ends your other sessions.
- Every route requires a session unless marked public; role, salon scope and the role's menus are re-read from the database on each request. Only admin changes menus (`/permissions`, BR-42).
- Password rule for any password that is set: at least 8 characters with a lowercase letter, an uppercase letter, a number and a special character (`src/auth/password-policy.ts`).

Design notes: `docs/auth-plan.md`.

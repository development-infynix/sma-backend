import { afterEach, describe, expect, it, vi } from 'vitest';
import { pgConfig } from './pg-config.js';

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('pgConfig', () => {
  it('uses DATABASE_URL_UNPOOLED for unpooled connections when it is set', () => {
    vi.stubEnv('DATABASE_URL', 'postgres://pooled.example/db');
    vi.stubEnv('DATABASE_URL_UNPOOLED', 'postgres://direct.example/db');
    expect(pgConfig({ unpooled: true }).connectionString).toContain('direct.example');
  });

  it('falls back to DATABASE_URL when no unpooled URL is configured', () => {
    vi.stubEnv('DATABASE_URL', 'postgres://pooled.example/db');
    vi.stubEnv('DATABASE_URL_UNPOOLED', '');
    expect(pgConfig({ unpooled: true }).connectionString).toContain('pooled.example');
  });

  it('explains which variables are missing', () => {
    vi.stubEnv('DATABASE_URL', '');
    vi.stubEnv('DATABASE_URL_UNPOOLED', '');
    expect(() => pgConfig({ unpooled: true })).toThrow(
      'DATABASE_URL_UNPOOLED or DATABASE_URL is required for this operation',
    );
  });
});

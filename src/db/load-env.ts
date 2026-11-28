import { existsSync } from 'node:fs';

/**
 * For standalone scripts (migrate, seed). Loads `.env` from the working directory
 * only when no database URL is already in the environment and the file exists.
 * On a host the variables come from its settings and there is no `.env`.
 */
export function loadLocalEnv(): void {
  if (process.env.DATABASE_URL || process.env.DATABASE_URL_UNPOOLED) return;
  if (existsSync('.env')) process.loadEnvFile('.env');
}

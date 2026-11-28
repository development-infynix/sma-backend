import { readFileSync } from 'node:fs';
import type { PoolConfig } from 'pg';

type PgConfigOptions = {
  unpooled?: boolean;
  /** Use this connection string instead of the environment (the test harness). */
  url?: string;
};

export function pgConfig({ unpooled = false, url: explicitUrl }: PgConfigOptions = {}): PoolConfig {
  // Migrations and seeding prefer a direct (unpooled) connection, but a single
  // DATABASE_URL is enough when the host provides only one.
  const rawUrl =
    explicitUrl ||
    (unpooled
      ? process.env.DATABASE_URL_UNPOOLED || process.env.DATABASE_URL
      : process.env.DATABASE_URL);

  if (!rawUrl) {
    throw new Error(
      unpooled
        ? 'DATABASE_URL_UNPOOLED or DATABASE_URL is required for this operation'
        : 'DATABASE_URL is required',
    );
  }

  const url = new URL(rawUrl);
  const sslMode = url.searchParams.get('sslmode');
  const sslRootCert = url.searchParams.get('sslrootcert');
  const channelBinding = url.searchParams.get('channel_binding');

  url.searchParams.delete('sslmode');
  url.searchParams.delete('sslrootcert');
  url.searchParams.delete('channel_binding');

  const ssl: PoolConfig['ssl'] =
    sslMode && sslMode !== 'disable'
      ? {
          rejectUnauthorized: sslMode === 'verify-ca' || sslMode === 'verify-full',
          ...(sslRootCert ? { ca: readFileSync(sslRootCert, 'utf8') } : {}),
        }
      : false;

  return {
    connectionString: url.toString(),
    ssl,
    max: 10,
    enableChannelBinding: channelBinding === 'require',
  };
}

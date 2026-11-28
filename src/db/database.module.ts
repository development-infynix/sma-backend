import { Global, Module, type OnApplicationShutdown } from '@nestjs/common';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import * as schema from './schema/index.js';
import { pgConfig } from './pg-config.js';
import { DRIZZLE_DB, PG_POOL } from './tokens.js';

type AppDatabase = NodePgDatabase<typeof schema>;

class DatabaseLifecycle implements OnApplicationShutdown {
  constructor(private readonly pool: Pool) {}

  async onApplicationShutdown(): Promise<void> {
    await this.pool.end();
  }
}

@Global()
@Module({
  providers: [
    {
      provide: PG_POOL,
      useFactory: () => new Pool(pgConfig()),
    },
    {
      provide: DRIZZLE_DB,
      useFactory: (pool: Pool): AppDatabase => drizzle(pool, { schema }),
      inject: [PG_POOL],
    },
    {
      provide: DatabaseLifecycle,
      useFactory: (pool: Pool) => new DatabaseLifecycle(pool),
      inject: [PG_POOL],
    },
  ],
  exports: [PG_POOL, DRIZZLE_DB],
})
export class DatabaseModule {}

export type { AppDatabase };

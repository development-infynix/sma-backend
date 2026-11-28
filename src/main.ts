import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import { AppModule } from './app.module.js';
import { configureApp } from './app.setup.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ trustProxy: true }),
  );

  await configureApp(app);
  app.enableShutdownHooks();

  const port = app.get(ConfigService).get<number>('PORT', 4000);
  // 0.0.0.0 is required for Fastify to be reachable inside Docker / on LAN hosts
  await app.listen(port, '0.0.0.0');
  console.log(`[salon-api] listening on http://localhost:${port}/api/v1`);
}

void bootstrap();

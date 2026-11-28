import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import helmet from '@fastify/helmet';
import { AppModule } from './app.module.js';
import { allowedOrigins } from './config/origins.js';

async function bootstrap(): Promise<void> {
  const app = await NestFactory.create<NestFastifyApplication>(
    AppModule,
    new FastifyAdapter({ trustProxy: true }),
  );

  const config = app.get(ConfigService);

  await app.register(helmet);
  app.setGlobalPrefix('api/v1');
  app.enableCors({
    origin: allowedOrigins(config.get<string>('CORS_ORIGINS')),
    credentials: true,
    // @fastify/cors allows only GET/HEAD/POST by default; the API also edits,
    // replaces and deletes.
    methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'],
  });

  // The envelope interceptor and exception filter are provided in AppModule
  // (APP_INTERCEPTOR / APP_FILTER) so they are injected and also run for
  // unmatched routes.
  app.useGlobalPipes(
    new ValidationPipe({
      whitelist: true,
      forbidNonWhitelisted: true,
      transform: true,
    }),
  );

  app.enableShutdownHooks();

  const port = config.get<number>('PORT', 4000);
  // 0.0.0.0 is required for Fastify to be reachable inside Docker / on LAN hosts
  await app.listen(port, '0.0.0.0');
  console.log(`[salon-api] listening on http://localhost:${port}/api/v1`);
}

void bootstrap();

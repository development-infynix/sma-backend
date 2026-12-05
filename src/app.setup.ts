import { ValidationPipe } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import helmet from '@fastify/helmet';
import multipart from '@fastify/multipart';
import { allowedOrigins } from './config/origins.js';

/**
 * Everything applied to the app outside AppModule. Shared by main.ts and the
 * integration test harness, so tests exercise the same prefix, CORS, headers
 * and validation as production.
 */
export async function configureApp(app: NestFastifyApplication): Promise<void> {
  const config = app.get(ConfigService);

  await app.register(helmet);
  await app.register(multipart, {
    limits: {
      fileSize: 10 * 1024 * 1024,
      files: 1,
    },
  });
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
}

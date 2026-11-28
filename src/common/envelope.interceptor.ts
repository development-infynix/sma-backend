import { Injectable, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { map } from 'rxjs/operators';
import { NoEnvelope } from './no-envelope.decorator.js';

/**
 * Wraps every successful response body in { data: ... }.
 * Handlers marked @NoEnvelope() bypass it (raw bytes, CSV, 204).
 */
@Injectable()
export class EnvelopeInterceptor implements NestInterceptor {
  constructor(private readonly reflector: Reflector) {}

  intercept(context: ExecutionContext, next: CallHandler) {
    const skip = this.reflector.get<boolean>('noEnvelope', context.getHandler());
    if (skip) return next.handle();

    return next.handle().pipe(map((data) => ({ data })));
  }
}
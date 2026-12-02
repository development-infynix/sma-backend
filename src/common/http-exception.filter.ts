import {
  Catch,
  HttpException,
  HttpStatus,
  Logger,
  type ArgumentsHost,
  type ExceptionFilter,
} from '@nestjs/common';
import { ErrorCodes, type ErrorCode } from './codes.js';
import type { FastifyReply } from 'fastify';

interface ErrorBody {
  error: {
    code: ErrorCode;
    message: string;
    details?: unknown;
    requestId?: string;
  };
}

/**
 * Normalises every error into the documented envelope shape.
 * ValidationPipe failures arrive as 400 with a details array.
 */
@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('HTTP');

  private mapStatus(status: number): ErrorCode {
    switch (status) {
      case HttpStatus.UNAUTHORIZED:
        return ErrorCodes.UNAUTHORIZED;
      case HttpStatus.FORBIDDEN:
        return ErrorCodes.FORBIDDEN;
      case HttpStatus.NOT_FOUND:
        return ErrorCodes.NOT_FOUND;
      case HttpStatus.BAD_REQUEST:
        return ErrorCodes.VALIDATION;
      default:
        return ErrorCodes.INTERNAL;
    }
  }

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const request = ctx.getRequest<{ id?: string }>();
    const response = ctx.getResponse<FastifyReply>();
    const requestId = request.id;

    if (exception instanceof HttpException) {
      const status = exception.getStatus();
      const exceptionResponse = exception.getResponse();
      const responseObject =
        typeof exceptionResponse === 'object' && exceptionResponse !== null
          ? (exceptionResponse as { code?: unknown; message?: unknown; details?: unknown })
          : undefined;
      const requestedCode = responseObject?.code;
      const code =
        typeof requestedCode === 'string' &&
        Object.values(ErrorCodes).includes(requestedCode as ErrorCode)
          ? (requestedCode as ErrorCode)
          : this.mapStatus(status);
      const body: ErrorBody = {
        error: {
          code,
          message:
            typeof responseObject?.message === 'string'
              ? responseObject.message
              : exception.message,
          details: responseObject?.details ?? exceptionResponse,
        },
      };
      response.status(status).send(body);
      return;
    }

    // Postgres refuses NUL characters in text; that is bad input, not a server fault.
    if ((exception as { code?: unknown } | null)?.code === '22021') {
      const message = 'The text contains a character that is not allowed.';
      response.status(HttpStatus.BAD_REQUEST).send({
        error: { code: ErrorCodes.VALIDATION, message, details: { message: [message] } },
      });
      return;
    }

    this.logger.error('Unhandled exception', {
      stack: exception instanceof Error ? exception.stack : String(exception),
      requestId,
    });
    response.status(HttpStatus.INTERNAL_SERVER_ERROR).send({
      error: {
        code: ErrorCodes.INTERNAL,
        message: 'Something went wrong.',
        requestId,
      },
    });
  }
}
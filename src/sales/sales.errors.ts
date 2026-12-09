import { HttpException, HttpStatus } from '@nestjs/common';
import { ErrorCodes } from '../common/codes.js';

function error(code: (typeof ErrorCodes)[keyof typeof ErrorCodes], status: HttpStatus, message: string): HttpException {
  return new HttpException({ code, message, details: { message: [message] } }, status);
}

export function invalid(message: string): HttpException {
  return error(ErrorCodes.VALIDATION, HttpStatus.BAD_REQUEST, message);
}

export function notFound(message: string): HttpException {
  return error(ErrorCodes.NOT_FOUND, HttpStatus.NOT_FOUND, message);
}

export function conflict(message: string): HttpException {
  return error(ErrorCodes.CONFLICT, HttpStatus.CONFLICT, message);
}

export function forbidden(message: string): HttpException {
  return error(ErrorCodes.FORBIDDEN, HttpStatus.FORBIDDEN, message);
}

/** 409 for a client duplicate (the Clients rules): `details` names the field and the client holding it. */
export function duplicate(
  message: string,
  details: { field: 'email' | 'phone'; clientId: string; clientName: string },
): HttpException {
  return new HttpException(
    { code: ErrorCodes.CONFLICT, message, details: { message: [message], ...details } },
    HttpStatus.CONFLICT,
  );
}

/** Postgres unique violation. */
export function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string }).code === '23505';
}

/** Postgres foreign-key violation (a client or salon id that does not exist). */
export function isForeignKeyViolation(error: unknown): boolean {
  return (error as { code?: string }).code === '23503';
}

/** A `timestamptz` read straight or through JSON, as an ISO string. */
export function iso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

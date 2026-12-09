import { HttpException, HttpStatus } from '@nestjs/common';
import { ErrorCodes, type ErrorCode } from '../common/codes.js';

function error(code: ErrorCode, status: HttpStatus, message: string, details?: unknown): HttpException {
  return new HttpException({ code, message, details: details ?? { message: [message] } }, status);
}
export function invalid(message: string) {
  return error(ErrorCodes.VALIDATION, HttpStatus.BAD_REQUEST, message);
}
export function transition(message: string) {
  return error(ErrorCodes.INVALID_TRANSITION, HttpStatus.BAD_REQUEST, message);
}
export function notFound(message: string) {
  return error(ErrorCodes.NOT_FOUND, HttpStatus.NOT_FOUND, message);
}
/** 409 for a duplicate (D2): `details` names the field and the client already holding it. */
export function duplicate(message: string, details: { field: 'email' | 'phone'; clientId: string; clientName: string }) {
  return error(ErrorCodes.CONFLICT, HttpStatus.CONFLICT, message, { message: [message], ...details });
}
/** Postgres unique violation. */
export function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string }).code === '23505';
}
/** A `timestamptz` read straight or through JSON, as an ISO string. */
export function iso(value: Date | string): string {
  return (value instanceof Date ? value : new Date(value)).toISOString();
}

import { SetMetadata } from '@nestjs/common';

/**
 * Marks a handler whose return value must not be wrapped in { data: ... }.
 * Use for raw bytes (photos), CSV and 204 responses.
 */
export const NoEnvelope = () => SetMetadata('noEnvelope', true);

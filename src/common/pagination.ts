export const MAX_PAGE_SIZE = 500;
export const DEFAULT_PAGE_SIZE = 100;

export interface PaginatedQuery {
  limit?: number;
  offset?: number;
}

export interface Page {
  limit: number;
  offset: number;
}

/**
 * Parses and clamps limit/offset query params.
 * Out-of-range values fall back to defaults rather than throwing —
 * validation of the query itself is the DTO's job.
 */
export function parsePagination(query: PaginatedQuery): Page {
  const limit = clampInt(query.limit, DEFAULT_PAGE_SIZE, 1, MAX_PAGE_SIZE);
  const offset = clampInt(query.offset, 0, 0, MAX_PAGE_SIZE * 100);
  return { limit, offset };
}

function clampInt(
  value: number | undefined,
  fallback: number,
  min: number,
  max: number,
): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  const truncated = Math.trunc(value);
  if (truncated < min || truncated > max) return fallback;
  return truncated;
}

/**
 * Splits a comma-separated env var into an array of origins for CORS.
 * Empty or unset returns an empty array (Fastify blocks all cross-origin calls).
 */
export function allowedOrigins(raw: string | undefined): string | string[] {
  if (!raw) return [];
  return raw.split(',').map((origin) => origin.trim()).filter(Boolean);
}

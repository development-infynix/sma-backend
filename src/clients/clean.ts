/**
 * How a client's details are cleaned before they are stored (clients-module.md §2.2). Shared by the
 * form (where a bad value is a 400) and the import (where it skips the row).
 */

export const MAX_CUSTOM_FIELDS = 50;
const MAX_KEY = 100;
const MAX_VALUE = 1000;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export class CleanError extends Error {}

export type CleanClient = {
  name: string;
  email: string | null;
  phone: string | null;
  customFields: Record<string, string>;
};

/** Trimmed, 1–200 characters. */
export function cleanName(value: unknown): string {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (!name) throw new CleanError('Enter the client’s name.');
  if (name.length > 200) throw new CleanError('The name can be at most 200 characters.');
  return name;
}

/** Trimmed and lowercased; blank is no email. */
export function cleanEmail(value: unknown): string | null {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!email) return null;
  if (email.length > 320 || !EMAIL.test(email)) throw new CleanError('Enter a valid email address.');
  return email;
}

/**
 * Digits only; blank is no phone. An Indian number keeps its 10 digits, so `+91 98765 43210`,
 * `098765 43210` and `9876543210` are one phone.
 */
export function cleanPhone(value: unknown): string | null {
  const raw = typeof value === 'number' ? String(value) : typeof value === 'string' ? value : '';
  let digits = raw.replace(/\D/g, '');
  if (!digits) {
    if (raw.trim()) throw new CleanError('Enter a phone number using digits.');
    return null;
  }
  if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
  else if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
  if (digits.length < 7 || digits.length > 15) throw new CleanError('Enter a phone number of 7 to 15 digits.');
  return digits;
}

/**
 * Text keys and values, trimmed; empty pairs dropped. A key without a value (or the other way
 * round) and a key repeated ignoring case are refused. At most 50.
 */
export function cleanCustomFields(value: unknown): Record<string, string> {
  if (value === undefined || value === null) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw new CleanError('Custom fields must be a list of names and values.');
  const result: Record<string, string> = {};
  const seen = new Set<string>();
  for (const [rawKey, rawValue] of Object.entries(value as Record<string, unknown>)) {
    if (rawValue !== null && typeof rawValue !== 'string' && typeof rawValue !== 'number' && typeof rawValue !== 'boolean') {
      throw new CleanError('Custom field values must be text.');
    }
    const key = rawKey.trim();
    const text = rawValue === null ? '' : String(rawValue).trim();
    if (!key && !text) continue;
    if (!key) throw new CleanError('Give every custom field a name.');
    if (!text) throw new CleanError(`Give “${key}” a value, or remove it.`);
    if (key.length > MAX_KEY) throw new CleanError(`A custom field name can be at most ${MAX_KEY} characters.`);
    if (text.length > MAX_VALUE) throw new CleanError(`A custom field value can be at most ${MAX_VALUE} characters.`);
    const folded = key.toLowerCase();
    if (seen.has(folded)) throw new CleanError(`“${key}” is there twice.`);
    seen.add(folded);
    result[key] = text;
  }
  if (seen.size > MAX_CUSTOM_FIELDS) throw new CleanError(`A client can have at most ${MAX_CUSTOM_FIELDS} custom fields.`);
  return result;
}

/** A whole client, with at least one of email or phone (D2). */
export function cleanClient(input: { name?: unknown; email?: unknown; phone?: unknown; customFields?: unknown }): CleanClient {
  const client = {
    name: cleanName(input.name),
    email: cleanEmail(input.email),
    phone: cleanPhone(input.phone),
    customFields: cleanCustomFields(input.customFields),
  };
  requireContact(client);
  return client;
}

export function requireContact(client: { email: string | null; phone: string | null }): void {
  if (!client.email && !client.phone) throw new CleanError('Add an email or a phone number.');
}

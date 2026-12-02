import { ValidateBy, type ValidationOptions } from 'class-validator';

/**
 * Password policy. Every password that is set (seed data today; create-user and
 * change-password endpoints later) must pass this. Login itself does not apply it:
 * sign-in only checks the stored hash, so the rules are never revealed there.
 */
export const PASSWORD_MIN_LENGTH = 8;
/** bcrypt ignores everything after this many bytes. */
export const PASSWORD_MAX_BYTES = 72;

const rules: ReadonlyArray<{ test: (value: string) => boolean; message: string }> = [
  { test: (v) => v.length >= PASSWORD_MIN_LENGTH, message: `at least ${PASSWORD_MIN_LENGTH} characters` },
  { test: (v) => /[a-z]/.test(v), message: 'one lowercase letter' },
  { test: (v) => /[A-Z]/.test(v), message: 'one uppercase letter' },
  { test: (v) => /[0-9]/.test(v), message: 'one number' },
  { test: (v) => /[^A-Za-z0-9\s]/.test(v), message: 'one special character' },
  {
    test: (v) => Buffer.byteLength(v, 'utf8') <= PASSWORD_MAX_BYTES,
    message: `at most ${PASSWORD_MAX_BYTES} characters`,
  },
];

/** Returns the unmet requirements; an empty array means the password is valid. */
export function passwordProblems(value: string): string[] {
  return rules.filter((rule) => !rule.test(value)).map((rule) => rule.message);
}

export function isValidPassword(value: unknown): value is string {
  return typeof value === 'string' && passwordProblems(value).length === 0;
}

/** DTO decorator for any field that sets a password. */
export function IsPolicyPassword(options?: ValidationOptions): PropertyDecorator {
  return ValidateBy(
    {
      name: 'isPolicyPassword',
      validator: {
        validate: (value: unknown) => isValidPassword(value),
        defaultMessage: (args) => {
          const value = typeof args?.value === 'string' ? args.value : '';
          return `Password needs ${passwordProblems(value).join(', ')}.`;
        },
      },
    },
    options,
  );
}

import { validate } from 'class-validator';
import { describe, expect, it } from 'vitest';
import { IsPolicyPassword, isValidPassword, passwordProblems } from './password-policy.js';

class SetPasswordInput {
  @IsPolicyPassword()
  password!: string;
}

describe('password policy', () => {
  it('accepts a password with lowercase, uppercase, number and special character', () => {
    expect(passwordProblems('Admin@123')).toEqual([]);
  });

  it.each([
    ['admin@123', 'one uppercase letter'],
    ['ADMIN@123', 'one lowercase letter'],
    ['Admin@abc', 'one number'],
    ['Admin1234', 'one special character'],
    ['Ad@1', 'at least 8 characters'],
    ['Aa1@' + 'x'.repeat(69), 'at most 72 characters'],
    ['Aa1@' + 'അ'.repeat(23), 'at most 72 characters'],
  ])('rejects %s (missing %s)', (password, problem) => {
    expect(passwordProblems(password)).toContain(problem);
  });

  it('does not count whitespace as a special character', () => {
    expect(isValidPassword('Admin 123')).toBe(false);
  });

  it('reports unmet rules through the DTO decorator', async () => {
    const input = Object.assign(new SetPasswordInput(), { password: '1234' });
    const [error] = await validate(input);
    expect(error?.constraints?.isPolicyPassword).toBe(
      'Password needs at least 8 characters, one lowercase letter, one uppercase letter, one special character.',
    );
  });
});

import { describe, expect, it } from 'vitest';
import { LoginLimiter, MAX_PER_ACCOUNT, MAX_PER_IP } from './login-limiter.js';

const limited = { status: 429, response: { code: 'RATE_LIMITED' } };
const caught = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error;
  }
  return undefined;
};

describe('LoginLimiter', () => {
  it('blocks an address after too many failures, and recovers after a minute', () => {
    const limiter = new LoginLimiter();
    for (let i = 0; i < MAX_PER_IP; i += 1) limiter.begin('1.1.1.1', `u${i}`, 0);
    expect(caught(() => limiter.begin('1.1.1.1', 'x', 1))).toMatchObject(limited);
    expect(caught(() => limiter.begin('2.2.2.2', 'x', 1))).toBeUndefined();
    expect(caught(() => limiter.begin('1.1.1.1', 'x', 60_001))).toBeUndefined();
  });

  it('blocks an account tried from many addresses', () => {
    const limiter = new LoginLimiter();
    for (let i = 0; i < MAX_PER_ACCOUNT; i += 1) limiter.begin(`1.1.1.${i}`, 'anu', 0);
    expect(caught(() => limiter.begin('9.9.9.9', 'anu', 1))).toMatchObject(limited);
    expect(caught(() => limiter.begin('9.9.9.9', 'bincy', 1))).toBeUndefined();
  });

  it('does not count successful sign-ins', () => {
    const limiter = new LoginLimiter();
    for (let i = 0; i < MAX_PER_ACCOUNT * 2; i += 1) limiter.begin('1.1.1.1', 'anu', 0)();
    expect(caught(() => limiter.begin('1.1.1.1', 'anu', 1))).toBeUndefined();
  });
});

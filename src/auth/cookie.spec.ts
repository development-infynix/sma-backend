import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  clearSessionCookie,
  hashSessionToken,
  readSessionCookie,
  sessionCookieName,
  setSessionCookie,
} from './cookie.js';

describe('session cookie helpers', () => {
  it('hashes the opaque token before it is stored', () => {
    const token = 'opaque-session-token';
    const expected = createHash('sha256').update(token).digest('hex');
    expect(hashSessionToken(token)).toBe(expected);
  });

  it('reads only the configured cookie from a cookie header', () => {
    expect(readSessionCookie('theme=dark; sm_session=abc123; other=1', 'sm_session')).toBe(
      'abc123',
    );
    expect(readSessionCookie('not_sm_session=wrong', 'sm_session')).toBeUndefined();
  });

  it('sets the required cookie attributes and only adds Secure when requested', () => {
    expect(setSessionCookie('token', 'sm_session', false)).toBe(
      'sm_session=token; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800',
    );
    expect(setSessionCookie('token', 'sm_session', true)).toContain('; Secure');
  });

  it('clears the session cookie using the same scope and security policy', () => {
    const value = clearSessionCookie('sm_session', true);
    expect(value).toContain('Path=/; HttpOnly; SameSite=Lax; Max-Age=0;');
    expect(value).toContain('; Secure');
  });

  it('uses the v2 cookie name when no override is configured', () => {
    expect(sessionCookieName()).toBe('sm_session');
  });
});

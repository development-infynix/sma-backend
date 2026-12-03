import { describe, expect, it } from 'vitest';
import { assertRole, assertSalonAccess, scopeSalonIds } from './scope.js';

const manager = {
  id: 'm1',
  name: 'Anjali',
  role: 'manager' as const,
  salonIds: ['s1'],
  clusterSalonIds: [],
  menus: [],
};

describe('scope helpers', () => {
  it('returns the actor salon scope', () => {
    expect(scopeSalonIds(manager)).toEqual(['s1']);
  });

  it('permits an in-scope salon and rejects a foreign one with OUT_OF_SCOPE', () => {
    expect(() => assertSalonAccess(manager, 's1')).not.toThrow();
    try {
      assertSalonAccess(manager, 's2');
      throw new Error('Expected the access check to fail');
    } catch (error) {
      expect(error).toMatchObject({
        status: 403,
        response: { code: 'OUT_OF_SCOPE' },
      });
    }
  });

  it('rejects a role outside the allowed set with FORBIDDEN', () => {
    try {
      assertRole(manager, 'admin');
      throw new Error('Expected the role check to fail');
    } catch (error) {
      expect(error).toMatchObject({
        status: 403,
        response: { code: 'FORBIDDEN' },
      });
    }
  });
});

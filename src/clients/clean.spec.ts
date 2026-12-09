import { describe, expect, it } from 'vitest';
import { CleanError, cleanClient, cleanCustomFields, cleanEmail, cleanPhone } from './clean.js';

describe('client cleaning (clients-module.md §2.2)', () => {
  it('stores an Indian phone as its 10 digits, however it is written', () => {
    for (const raw of ['+91 98765 43210', '098765 43210', '9876543210', '91-98765-43210', 9876543210]) {
      expect(cleanPhone(raw)).toBe('9876543210');
    }
    expect(cleanPhone('+44 20 7946 0958')).toBe('442079460958');
    expect(cleanPhone('  ')).toBeNull();
    expect(() => cleanPhone('12345')).toThrow(CleanError);
    expect(() => cleanPhone('call me')).toThrow(CleanError);
  });

  it('lowercases email and treats blank as none', () => {
    expect(cleanEmail('  Anu@Example.COM ')).toBe('anu@example.com');
    expect(cleanEmail('')).toBeNull();
    expect(() => cleanEmail('anu@')).toThrow(CleanError);
  });

  it('cleans custom fields', () => {
    expect(cleanCustomFields({ ' Birthday ': ' 12 Mar ', '': '  ', 'Visits': 3 })).toEqual({ Birthday: '12 Mar', Visits: '3' });
    expect(() => cleanCustomFields({ Birthday: '' })).toThrow('Give “Birthday” a value');
    expect(() => cleanCustomFields({ Allergy: 'x', ' allergy': 'y' })).toThrow('twice');
    expect(() => cleanCustomFields(['a'])).toThrow(CleanError);
    expect(() => cleanCustomFields(Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`k${i}`, 'v'])))).toThrow('at most 50');
  });

  it('needs a name and an email or phone', () => {
    expect(() => cleanClient({ name: 'Anu' })).toThrow('Add an email or a phone number.');
    expect(() => cleanClient({ name: ' ', phone: '9876543210' })).toThrow('name');
    expect(cleanClient({ name: '  Anu   Mathew ', phone: '98765 43210' })).toEqual({
      name: 'Anu Mathew', email: null, phone: '9876543210', customFields: {},
    });
  });
});

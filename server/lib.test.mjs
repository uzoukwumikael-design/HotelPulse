import { describe, expect, it } from 'vitest';
import crypto from 'node:crypto';
import { balanceOf, canRead, canWrite, checkPin, hashPin, makeLimiter, paystackSignatureOk, validPin } from './lib.mjs';

const room = { id: 'r', number: '101', type: 'Standard', rate: 2500000, status: 'dirty', updatedAt: 1 };

describe('permissions', () => {
  it('lets owner and manager write anything valid', () => {
    expect(canWrite('owner', 'rules', {}, undefined)).toBe(true);
    expect(canWrite('manager', 'rooms', { ...room, rate: 1 }, room)).toBe(true);
    expect(canWrite('owner', 'users', {}, undefined)).toBe(false);
  });
  it('stops front desk changing room prices or rewriting payments', () => {
    expect(canWrite('frontdesk', 'rooms', { ...room, status: 'clean' }, room)).toBe(true);
    expect(canWrite('frontdesk', 'rooms', { ...room, rate: 100 }, room)).toBe(false);
    expect(canWrite('frontdesk', 'rules', {}, undefined)).toBe(false);
    expect(canWrite('frontdesk', 'entries', { id: 'e' }, undefined)).toBe(true);
    expect(canWrite('frontdesk', 'entries', { id: 'e', amount: 1 }, { id: 'e', amount: 9 })).toBe(false);
  });
  it('stops front desk forging guest messages', () => {
    expect(canWrite('frontdesk', 'messages', { channel: 'app', direction: 'in' }, undefined)).toBe(false);
    expect(canWrite('frontdesk', 'messages', { channel: 'app', direction: 'out' }, undefined)).toBe(true);
  });
  it('limits housekeeping to clean/dirty and the staff chat', () => {
    expect(canWrite('housekeeping', 'rooms', { ...room, status: 'clean' }, room)).toBe(true);
    expect(canWrite('housekeeping', 'rooms', { ...room, status: 'ooo' }, room)).toBe(false);
    expect(canWrite('housekeeping', 'rooms', { ...room, status: 'clean' }, { ...room, status: 'occupied' })).toBe(false);
    expect(canWrite('housekeeping', 'bookings', {}, undefined)).toBe(false);
    expect(canWrite('housekeeping', 'messages', { channel: 'staff' }, undefined)).toBe(true);
    expect(canWrite('housekeeping', 'messages', { channel: 'app' }, undefined)).toBe(false);
  });
  it('hides guests and money from housekeeping', () => {
    expect(canRead('housekeeping', 'guests', {})).toBe(false);
    expect(canRead('housekeeping', 'entries', {})).toBe(false);
    expect(canRead('housekeeping', 'rooms', {})).toBe(true);
    expect(canRead('housekeeping', 'messages', { channel: 'app' })).toBe(false);
    expect(canRead('frontdesk', 'guests', {})).toBe(true);
  });
});

describe('pins', () => {
  it('hashes and checks', () => {
    const { salt, hash } = hashPin('4821');
    expect(checkPin('4821', salt, hash)).toBe(true);
    expect(checkPin('4822', salt, hash)).toBe(false);
  });
  it('accepts 4 to 8 digits only', () => {
    expect(validPin('1234')).toBe(true);
    expect(validPin('123')).toBe(false);
    expect(validPin('12a4')).toBe(false);
  });
});

describe('paystack signature', () => {
  const body = '{"event":"charge.success","data":{"reference":"x"}}';
  const sig = crypto.createHmac('sha512', 'sk_test_abc').update(body).digest('hex');
  it('accepts the right signature and rejects tampering', () => {
    expect(paystackSignatureOk('sk_test_abc', body, sig)).toBe(true);
    expect(paystackSignatureOk('sk_test_abc', body + ' ', sig)).toBe(false);
    expect(paystackSignatureOk('other', body, sig)).toBe(false);
    expect(paystackSignatureOk('sk_test_abc', body, undefined)).toBe(false);
    expect(paystackSignatureOk('', body, sig)).toBe(false);
  });
});

describe('misc', () => {
  it('balances', () => {
    expect(balanceOf([{ kind: 'charge', amount: 500 }, { kind: 'payment', amount: 200 }])).toBe(300);
  });
  it('limits', () => {
    const ok = makeLimiter(2, 1000);
    expect([ok('a', 0), ok('a', 1), ok('a', 2), ok('a', 1500)]).toEqual([true, true, false, true]);
  });
});

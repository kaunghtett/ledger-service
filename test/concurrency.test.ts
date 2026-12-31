import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { countByStatus, TestApi, times } from './support.js';

let api: TestApi;
beforeAll(async () => {
  api = await TestApi.start();
});
afterAll(() => api.stop());

describe('concurrent requests', () => {
  it('never spends the same money twice', async () => {
    const alice = await api.openFundedAccount('300');
    const bob = await api.openAccount();

    const results = await times(50, () => api.transfer(alice, bob, '10'));

    expect(countByStatus(results)).toEqual({ 201: 30, 422: 20 });
    expect(await api.balance(alice)).toBe('0');
    expect(await api.balance(bob)).toBe('300');
  });

  it('does not deadlock when transfers cross in opposite directions', async () => {
    const alice = await api.openFundedAccount('1000');
    const bob = await api.openFundedAccount('1000');

    const results = await times(100, (i) =>
      i % 2 === 0 ? api.transfer(alice, bob, '7') : api.transfer(bob, alice, '7'),
    );

    expect(countByStatus(results)).toEqual({ 201: 100 });
    expect(await api.balance(alice)).toBe('1000');
    expect(await api.balance(bob)).toBe('1000');
  });

  it('posts once when the same request arrives many times at once', async () => {
    const alice = await api.openFundedAccount('100');
    const bob = await api.openAccount();
    const key = randomUUID();

    const results = await times(20, () => api.transfer(alice, bob, '10', { key }));

    expect(countByStatus(results)).toEqual({ 201: 20 });
    expect(new Set(results.map(({ body }) => body.id)).size).toBe(1);
    expect(results.filter((r) => r.headers['idempotency-replayed'] === 'false')).toHaveLength(1);
    expect(await api.balance(bob)).toBe('10');
  });

  it('reverses a transfer once when many reversals race with different keys', async () => {
    const alice = await api.openFundedAccount('100');
    const bob = await api.openFundedAccount('1000');
    const { body: original } = await api.transfer(alice, bob, '40');

    const results = await times(10, () => api.reverse(original.id));

    expect(countByStatus(results)).toEqual({ 201: 1, 409: 9 });
    expect(await api.balance(alice)).toBe('100');
  });

  it('gives up on a locked account, and the same key works afterwards', async () => {
    const impatient = await TestApi.start({ lockTimeoutMs: 200 });
    const alice = await api.openFundedAccount('100');
    const bob = await api.openAccount();
    const key = randomUUID();

    try {
      await api.db.transaction(async (manager) => {
        await manager.query('SELECT 1 FROM accounts WHERE id = $1 FOR UPDATE', [alice]);
        const blocked = await impatient.transfer(alice, bob, '10', { key });
        expect([blocked.status, blocked.body.code]).toEqual([503, 'LEDGER_BUSY']);
        expect(blocked.headers['retry-after']).toBe('1');
      });

      const retried = await impatient.transfer(alice, bob, '10', { key });
      expect(retried.status).toBe(201);
      expect(retried.headers['idempotency-replayed']).toBe('false');
    } finally {
      await impatient.stop();
    }
  });
});

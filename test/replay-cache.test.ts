import { randomUUID } from 'node:crypto';
import { Redis } from 'ioredis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { countByStatus, TestApi, testConfig, times } from './support.js';

let api: TestApi;
let redis: Redis;
beforeAll(async () => {
  api = await TestApi.start();
  redis = new Redis(testConfig().redisUrl);
});
afterAll(async () => {
  await api.stop();
  redis.disconnect();
});

describe('replay cache', () => {
  it('answers a repeat without touching PostgreSQL', async () => {
    const alice = await api.openFundedAccount('100');
    const bob = await api.openAccount();
    const key = randomUUID();
    const first = await api.transfer(alice, bob, '10', { key });

    // Any query on idempotency_keys would now wait for this lock and end in a 503.
    await api.db.transaction(async (manager) => {
      await manager.query('LOCK TABLE idempotency_keys IN ACCESS EXCLUSIVE MODE');

      const repeat = await api.transfer(alice, bob, '10', { key });
      expect(repeat.status).toBe(201);
      expect(repeat.body).toEqual(first.body);
      expect(repeat.headers['idempotency-replayed']).toBe('true');

      const different = await api.transfer(alice, bob, '11', { key });
      expect(different.body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    });
  });

  it('still pays only once after Redis has lost everything', async () => {
    const alice = await api.openFundedAccount('100');
    const bob = await api.openAccount();
    const key = randomUUID();
    const first = await api.transfer(alice, bob, '10', { key });

    await redis.flushdb();
    const repeats = await times(20, () => api.transfer(alice, bob, '10', { key }));

    expect(repeats.every(({ body }) => body.id === first.body.id)).toBe(true);
    expect(await api.balance(bob)).toBe('10');
  });

  it('does not remember a payment that was refused', async () => {
    const alice = await api.openAccount();
    const bob = await api.openAccount();
    const key = randomUUID();

    expect((await api.transfer(alice, bob, '10', { key })).status).toBe(422);
    expect(await redis.keys(`*${key}`)).toEqual([]);
  });

  it('keeps working, and pays only once, while Redis is down', async () => {
    const withoutRedis = await TestApi.start({ redisUrl: 'redis://127.0.0.1:1' });
    try {
      const alice = await withoutRedis.openFundedAccount('100');
      const bob = await withoutRedis.openAccount();
      const key = randomUUID();

      const results = await times(20, () => withoutRedis.transfer(alice, bob, '10', { key }));

      expect(countByStatus(results)).toEqual({ 201: 20 });
      expect(await withoutRedis.balance(bob)).toBe('10');
    } finally {
      await withoutRedis.stop();
    }
  });

  it('does not wait for Redis when it stops answering', async () => {
    const alice = await api.openFundedAccount('100');
    const bob = await api.openAccount();

    await redis.client('PAUSE', 2000, 'ALL');
    const startedAt = Date.now();
    const { status } = await api.transfer(alice, bob, '10');
    const elapsed = Date.now() - startedAt;
    await redis.ping(); // answered once the pause is over, so later tests are not affected

    expect(status).toBe(201);
    expect(elapsed).toBeLessThan(1000);
  });
});

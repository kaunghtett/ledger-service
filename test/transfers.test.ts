import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AccountEntryResponse } from '../src/accounts/accounts.dto.js';
import { TestApi } from './support.js';

let api: TestApi;
beforeAll(async () => {
  api = await TestApi.start();
});
afterAll(() => api.stop());

describe('transfers', () => {
  it('moves money and records both sides', async () => {
    const alice = await api.openFundedAccount('10000');
    const bob = await api.openAccount();

    const { status, body } = await api.transfer(alice, bob, '2500', { description: 'Lunch' });

    expect(status).toBe(201);
    expect(body).toMatchObject({
      kind: 'transfer',
      currency: 'USD',
      description: 'Lunch',
      reversesTransactionId: null,
      postings: [
        { accountId: alice, amount: '-2500', balanceAfter: '7500' },
        { accountId: bob, amount: '2500', balanceAfter: '2500' },
      ],
    });
    expect(await api.balance(alice)).toBe('7500');
    expect(await api.balance(bob)).toBe('2500');
    expect((await api.get(`/transfers/${body.id}`)).body).toEqual(body);
  });

  it('keeps amounts exact beyond the safe range of a JavaScript number', async () => {
    const treasury = await api.openAccount('system');
    const vault = await api.openAccount();
    for (let i = 0; i < 10; i++) await api.transfer(treasury, vault, '999999999999999');
    await api.transfer(treasury, vault, '3');

    expect(await api.balance(vault)).toBe('9999999999999993');
    expect(await api.balance(treasury)).toBe('-9999999999999993');
  });

  it('refuses to overdraw a customer account and writes nothing', async () => {
    const alice = await api.openFundedAccount('100');
    const bob = await api.openAccount();

    const { status, body } = await api.transfer(alice, bob, '101');

    expect(status).toBe(422);
    expect(body.code).toBe('INSUFFICIENT_FUNDS');
    expect(await api.balance(alice)).toBe('100');
    expect((await api.get<unknown[]>(`/accounts/${bob}/entries`)).body).toEqual([]);
  });

  it('refuses a currency that does not match the accounts', async () => {
    const usd = await api.openFundedAccount('100');
    const eur = await api.openAccount('customer', 'EUR');

    expect((await api.transfer(usd, eur, '10')).body.code).toBe('CURRENCY_MISMATCH');
  });

  it('refuses unknown accounts and transfers to the same account', async () => {
    const alice = await api.openFundedAccount('100');

    const unknown = await api.transfer(alice, randomUUID(), '10');
    expect([unknown.status, unknown.body.code]).toEqual([404, 'ACCOUNT_NOT_FOUND']);

    const self = await api.transfer(alice, alice.toUpperCase(), '10');
    expect([self.status, self.body.code]).toEqual([422, 'SAME_ACCOUNT']);
  });

  it.each(['0', '-5', '1.5', '1e3', '', '1000000000000000'])('rejects amount %j', async (amount) => {
    const { status } = await api.transfer(randomUUID(), randomUUID(), amount);
    expect(status).toBe(400);
  });

  it('rejects a numeric amount and a missing Idempotency-Key', async () => {
    const body = {
      fromAccountId: randomUUID(),
      toAccountId: randomUUID(),
      amount: '10',
      currency: 'USD',
    };
    expect((await api.post('/transfers', { ...body, amount: 10 }, 'k')).status).toBe(400);
    expect((await api.post('/transfers', body)).status).toBe(400);
  });

  it('pages through account entries, newest first', async () => {
    const alice = await api.openFundedAccount('100');
    const bob = await api.openAccount();
    for (const amount of ['1', '2', '3']) await api.transfer(alice, bob, amount);

    const path = `/accounts/${bob}/entries?limit=2`;
    const first = (await api.get<AccountEntryResponse[]>(path)).body;
    const second = (await api.get<AccountEntryResponse[]>(`${path}&cursor=${first[1]!.id}`)).body;

    expect(first.map((entry) => entry.amount)).toEqual(['3', '2']);
    expect(second.map((entry) => entry.amount)).toEqual(['1']);
  });
});

describe('reversals', () => {
  it('posts the exact opposite and leaves the original untouched', async () => {
    const alice = await api.openFundedAccount('100');
    const bob = await api.openAccount();
    const { body: original } = await api.transfer(alice, bob, '40');

    const { status, body } = await api.reverse(original.id);

    expect(status).toBe(201);
    expect(body).toMatchObject({ kind: 'reversal', reversesTransactionId: original.id });
    expect(await api.balance(alice)).toBe('100');
    expect(await api.balance(bob)).toBe('0');
    expect((await api.get(`/transfers/${original.id}`)).body).toEqual(original);
  });

  it('refuses a second reversal, and a reversal of a reversal', async () => {
    const alice = await api.openFundedAccount('100');
    const bob = await api.openAccount();
    const { body: original } = await api.transfer(alice, bob, '40');
    const { body: reversal } = await api.reverse(original.id);

    const again = await api.reverse(original.id);
    expect([again.status, again.body.code]).toEqual([409, 'ALREADY_REVERSED']);
    expect((await api.reverse(reversal.id)).body.code).toBe('NOT_REVERSIBLE');
    expect((await api.reverse(randomUUID())).status).toBe(404);
  });

  it('is refused when the receiver has already spent the money', async () => {
    const alice = await api.openFundedAccount('100');
    const bob = await api.openAccount();
    const { body: original } = await api.transfer(alice, bob, '40');
    await api.transfer(bob, alice, '30');

    expect((await api.reverse(original.id)).body.code).toBe('INSUFFICIENT_FUNDS');
  });
});

describe('idempotency', () => {
  it('returns the original result for a repeated request', async () => {
    const alice = await api.openFundedAccount('100');
    const bob = await api.openAccount();
    const key = randomUUID();

    const first = await api.transfer(alice, bob, '10', { key });
    const second = await api.transfer(alice, bob, '10', { key });

    expect(second.status).toBe(201);
    expect(second.body).toEqual(first.body);
    expect(first.headers['idempotency-replayed']).toBe('false');
    expect(second.headers['idempotency-replayed']).toBe('true');
    expect(await api.balance(bob)).toBe('10');
  });

  it('refuses the same key for a different request', async () => {
    const alice = await api.openFundedAccount('100');
    const bob = await api.openAccount();
    const key = randomUUID();
    const { body: transfer } = await api.transfer(alice, bob, '10', { key });

    expect((await api.transfer(alice, bob, '11', { key })).body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect((await api.reverse(transfer.id, key)).body.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await api.balance(bob)).toBe('10');
  });

  it('does not use up the key when the request fails', async () => {
    const alice = await api.openAccount();
    const bob = await api.openAccount();
    const treasury = await api.openAccount('system');
    const key = randomUUID();

    expect((await api.transfer(alice, bob, '10', { key })).status).toBe(422);
    await api.transfer(treasury, alice, '10');
    expect((await api.transfer(alice, bob, '10', { key })).status).toBe(201);
  });
});

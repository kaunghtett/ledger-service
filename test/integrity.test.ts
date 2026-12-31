import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { TestApi, times } from './support.js';

interface Reconciliation {
  balanced: boolean;
  accountMismatches: { accountId: string; balance: string; postedTotal: string }[];
  unbalancedTransactions: string[];
}

interface Event {
  sequence: string;
  type: string;
  subjectId: string;
  payload: { postings?: { accountId: string; amount: string }[] };
}

let api: TestApi;
beforeAll(async () => {
  api = await TestApi.start();
});
afterAll(() => api.stop());

/** These bypass the application and write SQL directly: the database has to hold the line alone. */
describe('database rules', () => {
  it.each(['ledger_transactions', 'postings', 'ledger_events'])('%s is append-only', async (table) => {
    await api.openFundedAccount('1');
    const change = `UPDATE ${table} SET created_at = now()`;
    for (const sql of [change, `DELETE FROM ${table}`, `TRUNCATE ${table} CASCADE`]) {
      await expect(api.db.query(sql)).rejects.toThrow('is append-only');
    }
  });

  it('rejects a transaction whose postings do not add up to zero', async () => {
    const a = await api.openAccount('system');
    const b = await api.openAccount('system');
    await expect(insertTransaction([[a, -100], [b, 99]])).rejects.toThrow('is not balanced');
  });

  it('rejects a transaction with fewer than two postings', async () => {
    const a = await api.openAccount('system');
    await expect(insertTransaction([])).rejects.toThrow('is not balanced');
    await expect(insertTransaction([[a, 100]])).rejects.toThrow('is not balanced');
  });

  it('rejects a posting in a currency the account does not hold', async () => {
    const usd = await api.openAccount('system', 'USD');
    const eur = await api.openAccount('system', 'EUR');
    await expect(insertTransaction([[usd, -100], [eur, 100]])).rejects.toThrow('foreign key');
  });

  it('rejects a negative customer balance', async () => {
    const alice = await api.openAccount();
    await expect(
      api.db.query('UPDATE accounts SET balance = -1 WHERE id = $1', [alice]),
    ).rejects.toThrow('customer_balance_not_negative');
  });

  function insertTransaction(legs: [accountId: string, amount: number][]): Promise<void> {
    return api.db.transaction(async (manager) => {
      const id = randomUUID();
      await manager.query(
        `INSERT INTO ledger_transactions (id, kind, currency) VALUES ($1, 'transfer', 'USD')`,
        [id],
      );
      for (const [accountId, amount] of legs) {
        await manager.query(
          `INSERT INTO postings (transaction_id, account_id, currency, amount, balance_after)
           VALUES ($1, $2, 'USD', $3, 0)`,
          [id, accountId, amount],
        );
      }
    });
  }
});

describe('event record', () => {
  it('has one event per change, and none for a refused request', async () => {
    const [{ last }] = await api.db.query<[{ last: string }]>(
      'SELECT COALESCE(MAX(sequence), 0)::text AS last FROM ledger_events',
    );
    const treasury = await api.openAccount('system');
    const alice = await api.openAccount();
    const { body: transfer } = await api.transfer(treasury, alice, '50');
    await api.transfer(alice, treasury, '51');
    const { body: reversal } = await api.reverse(transfer.id);

    const { body: events } = await api.get<Event[]>(`/events?cursor=${last}`);

    expect(events.map(({ type, subjectId }) => [type, subjectId])).toEqual([
      ['account.opened', treasury],
      ['account.opened', alice],
      ['transfer.posted', transfer.id],
      ['transfer.reversed', reversal.id],
    ]);
    expect(events[2]!.payload.postings).toMatchObject([
      { accountId: treasury, amount: '-50' },
      { accountId: alice, amount: '50' },
    ]);
  });
});

describe('reconciliation', () => {
  it('stays balanced while a random mix of transfers and reversals is running', async () => {
    const accounts = await times(5, () => api.openFundedAccount('500'));
    const pick = () => accounts[Math.floor(Math.random() * accounts.length)]!;

    const work = times(150, async () => {
      const amount = String(1 + Math.floor(Math.random() * 200));
      const { status, body } = await api.transfer(pick(), pick(), amount);
      if (status === 201 && Math.random() < 0.3) await api.reverse(body.id);
    });
    const during = await times(5, () => api.get<Reconciliation>('/reconciliation'));
    await work;

    for (const { body } of [...during, await api.get<Reconciliation>('/reconciliation')]) {
      expect(body).toEqual({ balanced: true, accountMismatches: [], unbalancedTransactions: [] });
    }
    const balances = await Promise.all(accounts.map((id) => api.balance(id)));
    expect(balances.reduce((sum, balance) => sum + BigInt(balance), 0n)).toBe(2500n);
  });

  it('reports an account whose cached balance was changed behind its back', async () => {
    const alice = await api.openFundedAccount('100');
    const setBalance = (balance: number) =>
      api.db.query('UPDATE accounts SET balance = $1 WHERE id = $2', [balance, alice]);

    await setBalance(999);
    const { body } = await api.get<Reconciliation>('/reconciliation');
    await setBalance(100);

    expect(body.balanced).toBe(false);
    expect(body.accountMismatches).toEqual([
      { accountId: alice, balance: '999', postedTotal: '100' },
    ]);
  });
});

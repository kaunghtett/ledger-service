import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { DataSource, type EntityManager } from 'typeorm';
import { Account } from '../accounts/account.entity.js';
import { LedgerError } from '../common/errors.js';
import { LedgerEvent } from '../events/ledger-event.entity.js';
import { queueWebhook } from '../webhooks/queue-webhook.js';
import { assertSameRequest, claimIdempotencyKey, hashRequest } from './idempotency.js';
import { LedgerTransaction } from './ledger-transaction.entity.js';
import { Posting } from './posting.entity.js';
import { ReplayCache } from './replay-cache.js';

export interface TransferInput {
  fromAccountId: string;
  toAccountId: string;
  amount: bigint;
  currency: string;
  description: string | null;
}

export interface TransactionWithPostings {
  transaction: LedgerTransaction;
  postings: Posting[];
}

export interface LedgerResult extends TransactionWithPostings {
  /** True when the idempotency key had been used before and nothing new was posted. */
  replayed: boolean;
}

interface Leg {
  accountId: string;
  amount: bigint;
}

type NewTransaction = Omit<LedgerTransaction, 'createdAt'> & { legs: Leg[] };

@Injectable()
export class LedgerService {
  constructor(
    private readonly dataSource: DataSource,
    private readonly replays: ReplayCache,
  ) {}

  async transfer(input: TransferInput, idempotencyKey: string): Promise<LedgerResult> {
    const { fromAccountId, toAccountId, amount, currency, description } = input;
    if (fromAccountId === toAccountId) {
      throw new LedgerError('SAME_ACCOUNT', 'Cannot transfer to the same account');
    }

    const requestHash = hashRequest('transfer', [
      fromAccountId,
      toAccountId,
      amount.toString(),
      currency,
      description,
    ]);

    return this.once(idempotencyKey, requestHash, async (manager, id) => {
      const accounts = await this.lockAccounts(manager, [fromAccountId, toAccountId]);
      await this.post(manager, accounts, {
        id,
        kind: 'transfer',
        currency,
        description,
        reversesTransactionId: null,
        legs: [
          { accountId: fromAccountId, amount: -amount },
          { accountId: toAccountId, amount },
        ],
      });
    });
  }

  /** Posted entries are never edited. A mistake is corrected by posting its exact opposite. */
  async reverse(transactionId: string, idempotencyKey: string): Promise<LedgerResult> {
    const requestHash = hashRequest('reversal', [transactionId]);

    return this.once(idempotencyKey, requestHash, async (manager, id) => {
      const original = await this.load(manager, transactionId);
      if (original.transaction.kind === 'reversal') {
        throw new LedgerError('NOT_REVERSIBLE', 'A reversal cannot be reversed');
      }

      // Look for an earlier reversal only after taking the locks. Two reversals of the same transfer
      // lock the same accounts, so the second one waits here and then sees the first.
      const accounts = await this.lockAccounts(
        manager,
        original.postings.map((posting) => posting.accountId),
      );
      if (await manager.existsBy(LedgerTransaction, { reversesTransactionId: transactionId })) {
        throw new LedgerError('ALREADY_REVERSED', `Transfer ${transactionId} is already reversed`);
      }

      await this.post(manager, accounts, {
        id,
        kind: 'reversal',
        currency: original.transaction.currency,
        description: original.transaction.description,
        reversesTransactionId: transactionId,
        legs: original.postings.map(({ accountId, amount }) => ({ accountId, amount: -amount })),
      });
    });
  }

  get(transactionId: string): Promise<TransactionWithPostings> {
    return this.load(this.dataSource.manager, transactionId);
  }

  /**
   * Runs `work` at most once per key. Redis answers most repeats. When it cannot, PostgreSQL decides:
   * there the key and the work commit together, or not at all.
   */
  private async once(
    key: string,
    requestHash: string,
    work: (manager: EntityManager, transactionId: string) => Promise<void>,
  ): Promise<LedgerResult> {
    const cached = await this.replays.find(key);
    if (cached) {
      assertSameRequest(cached.requestHash, requestHash);
      return { ...cached.result, replayed: true };
    }

    const { replayed, ...result } = await this.dataSource.transaction(async (manager) => {
      const transactionId = randomUUID();
      const { replayOf } = await claimIdempotencyKey(manager, { key, requestHash, transactionId });
      if (replayOf) return { ...(await this.load(manager, replayOf)), replayed: true };

      await work(manager, transactionId);
      return { ...(await this.load(manager, transactionId)), replayed: false };
    });
    await this.replays.save(key, { requestHash, result });
    return { ...result, replayed };
  }

  /**
   * SELECT ... FOR UPDATE, always in id order. A->B and B->A running together therefore ask for the
   * same first lock, and one waits for the other instead of both waiting forever.
   */
  private async lockAccounts(manager: EntityManager, ids: string[]): Promise<Map<string, Account>> {
    const accounts = await manager
      .createQueryBuilder(Account, 'account')
      .where('account.id IN (:...ids)', { ids })
      .orderBy('account.id', 'ASC')
      .setLock('pessimistic_write')
      .getMany();

    const byId = new Map(accounts.map((account) => [account.id, account]));
    for (const id of ids) {
      if (!byId.has(id)) throw new LedgerError('ACCOUNT_NOT_FOUND', `Account ${id} does not exist`);
    }
    return byId;
  }

  /** Writes the transaction, its postings, the new balances, the event and the webhook. Accounts must be locked. */
  private async post(
    manager: EntityManager,
    accounts: Map<string, Account>,
    { legs, ...transaction }: NewTransaction,
  ): Promise<void> {
    const postings = legs.map(({ accountId, amount }) => {
      const account = accounts.get(accountId)!;
      if (account.currency !== transaction.currency) {
        throw new LedgerError(
          'CURRENCY_MISMATCH',
          `Account ${accountId} holds ${account.currency}, not ${transaction.currency}`,
        );
      }
      const balanceAfter = account.balance + amount;
      if (account.type === 'customer' && balanceAfter < 0n) {
        throw new LedgerError('INSUFFICIENT_FUNDS', `Account ${accountId} has insufficient funds`);
      }
      return {
        transactionId: transaction.id,
        accountId,
        currency: transaction.currency,
        amount,
        balanceAfter,
      };
    });

    await manager.insert(LedgerTransaction, transaction);
    await manager.insert(Posting, postings);
    for (const { accountId, balanceAfter } of postings) {
      await manager.update(Account, { id: accountId }, { balance: balanceAfter });
    }
    await manager.insert(LedgerEvent, {
      type: transaction.kind === 'transfer' ? 'transfer.posted' : 'transfer.reversed',
      subjectId: transaction.id,
      payload: {
        currency: transaction.currency,
        description: transaction.description,
        reversesTransactionId: transaction.reversesTransactionId,
        postings: postings.map(({ accountId, amount, balanceAfter }) => ({
          accountId,
          amount: amount.toString(),
          balanceAfter: balanceAfter.toString(),
        })),
      },
    });
    await queueWebhook(manager, transaction, postings);
  }

  private async load(manager: EntityManager, id: string): Promise<TransactionWithPostings> {
    const transaction = await manager.findOneBy(LedgerTransaction, { id });
    if (!transaction) {
      throw new LedgerError('TRANSACTION_NOT_FOUND', `Transaction ${id} does not exist`);
    }
    const postings = await manager.find(Posting, {
      where: { transactionId: id },
      order: { id: 'ASC' },
    });
    return { transaction, postings };
  }
}

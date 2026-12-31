import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { DataSource, LessThan } from 'typeorm';
import { LedgerError } from '../common/errors.js';
import { LedgerEvent } from '../events/ledger-event.entity.js';
import { Posting } from '../ledger/posting.entity.js';
import { Account, type AccountType } from './account.entity.js';

@Injectable()
export class AccountsService {
  constructor(private readonly dataSource: DataSource) {}

  open(input: { name: string; type: AccountType; currency: string }): Promise<Account> {
    return this.dataSource.transaction(async (manager) => {
      const id = randomUUID();
      await manager.insert(Account, { id, ...input, balance: 0n });
      await manager.insert(LedgerEvent, { type: 'account.opened', subjectId: id, payload: input });
      return manager.findOneByOrFail(Account, { id });
    });
  }

  async get(id: string): Promise<Account> {
    const account = await this.dataSource.manager.findOneBy(Account, { id });
    if (!account) throw new LedgerError('ACCOUNT_NOT_FOUND', `Account ${id} does not exist`);
    return account;
  }

  /** Newest first. */
  async entries(accountId: string, page: { cursor?: string; limit: number }): Promise<Posting[]> {
    await this.get(accountId);
    return this.dataSource.manager.find(Posting, {
      where: { accountId, ...(page.cursor && { id: LessThan(page.cursor) }) },
      order: { id: 'DESC' },
      take: page.limit,
    });
  }
}

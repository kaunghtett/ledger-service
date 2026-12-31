import type { DataSourceOptions } from 'typeorm';
import { Account } from '../accounts/account.entity.js';
import type { Config } from '../config.js';
import { LedgerEvent } from '../events/ledger-event.entity.js';
import { IdempotencyKey } from '../ledger/idempotency-key.entity.js';
import { LedgerTransaction } from '../ledger/ledger-transaction.entity.js';
import { Posting } from '../ledger/posting.entity.js';
import { InitialSchema1798703220000 } from './migrations/1798703220000-initial-schema.js';

export function dataSourceOptions(config: Config): DataSourceOptions {
  return {
    type: 'postgres',
    url: config.databaseUrl,
    entities: [Account, LedgerTransaction, Posting, IdempotencyKey, LedgerEvent],
    migrations: [InitialSchema1798703220000],
    synchronize: false,
    poolSize: config.poolSize,
    // A request gives up on a busy account instead of holding a pooled connection forever.
    extra: { lock_timeout: config.lockTimeoutMs },
  };
}

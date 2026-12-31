import { Injectable, Logger, type OnApplicationShutdown } from '@nestjs/common';
import { Redis } from 'ioredis';
import type { TransactionWithPostings } from './ledger.service.js';

export interface CachedReplay {
  requestHash: string;
  result: TransactionWithPostings;
}

const KEY_PREFIX = 'ledger:replay:v1:';
const KEEP_FOR_SECONDS = 24 * 60 * 60;
const GIVE_UP_AFTER_MS = 100;

/**
 * Answers repeated requests from Redis, so that a client retrying in a loop does not cost a database
 * transaction each time. It only makes repeats faster and never decides whether to move money: a miss,
 * an error or a slow answer all mean "ask PostgreSQL".
 *
 * Nothing needs invalidating, because a posted transaction never changes.
 */
@Injectable()
export class ReplayCache implements OnApplicationShutdown {
  private readonly logger = new Logger(ReplayCache.name);
  private readonly redis: Redis;

  constructor(redisUrl: string) {
    this.redis = new Redis(redisUrl, {
      enableOfflineQueue: false, // fail at once while disconnected, instead of waiting
      commandTimeout: GIVE_UP_AFTER_MS,
      retryStrategy: (attempt) => Math.min(attempt * 200, 5000),
    });
    this.redis.on('error', (error: Error) => this.logger.warn(`Redis: ${error.message}`));
  }

  async find(key: string): Promise<CachedReplay | null> {
    try {
      const value = await this.redis.get(KEY_PREFIX + key);
      return value === null ? null : deserialize(value);
    } catch {
      return null;
    }
  }

  /** Call only after the database transaction has committed. */
  async save(key: string, replay: CachedReplay): Promise<void> {
    try {
      await this.redis.set(KEY_PREFIX + key, serialize(replay), 'EX', KEEP_FOR_SECONDS);
    } catch {
      // PostgreSQL has the key, so the next repeat is slower but still correct.
    }
  }

  onApplicationShutdown(): void {
    this.redis.disconnect();
  }
}

function serialize(replay: CachedReplay): string {
  return JSON.stringify(replay, (_, value: unknown) =>
    typeof value === 'bigint' ? value.toString() : value,
  );
}

/** JSON has no bigint or date, so both arrive as strings. */
type Serialized<T> = { [K in keyof T]: T[K] extends bigint | Date ? string : T[K] };

function deserialize(value: string): CachedReplay {
  const { requestHash, result } = JSON.parse(value) as {
    requestHash: string;
    result: {
      transaction: Serialized<TransactionWithPostings['transaction']>;
      postings: Serialized<TransactionWithPostings['postings'][number]>[];
    };
  };
  return {
    requestHash,
    result: {
      transaction: { ...result.transaction, createdAt: new Date(result.transaction.createdAt) },
      postings: result.postings.map((posting) => ({
        ...posting,
        amount: BigInt(posting.amount),
        balanceAfter: BigInt(posting.balanceAfter),
        createdAt: new Date(posting.createdAt),
      })),
    },
  };
}

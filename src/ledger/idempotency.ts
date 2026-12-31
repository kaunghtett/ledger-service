import { createHash } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { LedgerError } from '../common/errors.js';
import { IdempotencyKey } from './idempotency-key.entity.js';

/** Fields are listed in a fixed order by the caller, so equal requests always hash the same. */
export function hashRequest(operation: string, fields: ReadonlyArray<string | null>): string {
  return createHash('sha256')
    .update(JSON.stringify([operation, ...fields]))
    .digest('hex');
}

export function assertSameRequest(originalHash: string, requestHash: string): void {
  if (originalHash !== requestHash) {
    throw new LedgerError(
      'IDEMPOTENCY_KEY_REUSED',
      'This Idempotency-Key was already used for a different request',
    );
  }
}

/**
 * Claims the key for `transactionId`, or returns the id of the transaction that already owns it.
 *
 * If another request is using the same key right now, the INSERT waits on the primary key until that
 * request commits (we then see its row) or rolls back (our insert goes through). So there is no
 * "in progress" state to store, time out or clean up.
 */
export async function claimIdempotencyKey(
  manager: EntityManager,
  claim: { key: string; requestHash: string; transactionId: string },
): Promise<{ replayOf: string | null }> {
  const inserted = await manager
    .createQueryBuilder()
    .insert()
    .into(IdempotencyKey)
    .values(claim)
    .orIgnore()
    .returning('key')
    .execute();
  if ((inserted.raw as unknown[]).length === 1) return { replayOf: null };

  const existing = await manager.findOneByOrFail(IdempotencyKey, { key: claim.key });
  assertSameRequest(existing.requestHash, claim.requestHash);
  return { replayOf: existing.transactionId };
}

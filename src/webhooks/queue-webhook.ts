import type { EntityManager } from 'typeorm';
import type { LedgerTransaction } from '../ledger/ledger-transaction.entity.js';
import type { WebhookData, WebhookType } from './webhook-delivery.entity.js';

/**
 * Queues a message for the account that was paid, or whose payment was reversed. Does nothing if that
 * account has no webhook.
 *
 * Must run in the payment's own database transaction. Then a payment can never be saved without its
 * message, and no message can report a payment that was rolled back.
 */
export async function queueWebhook(
  manager: EntityManager,
  transaction: Omit<LedgerTransaction, 'createdAt'>,
  postings: { accountId: string; amount: bigint }[],
): Promise<void> {
  const isReversal = transaction.kind === 'reversal';
  const type: WebhookType = isReversal ? 'payment.reversed' : 'payment.received';

  for (const { accountId, amount } of postings) {
    const isPayee = isReversal ? amount < 0n : amount > 0n;
    if (!isPayee) continue;

    // Only what the merchant may know: nothing about the payer or anyone's balance.
    const data: WebhookData = {
      accountId,
      transactionId: transaction.id,
      reversesTransactionId: transaction.reversesTransactionId,
      amount: (isReversal ? -amount : amount).toString(),
      currency: transaction.currency,
      description: transaction.description,
    };
    await manager.query(
      `INSERT INTO webhook_deliveries (account_id, transaction_id, type, data)
       SELECT account_id, $2, $3, $4 FROM webhook_endpoints WHERE account_id = $1`,
      [accountId, transaction.id, type, data],
    );
  }
}

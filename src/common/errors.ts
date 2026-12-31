export type ErrorCode =
  | 'ACCOUNT_NOT_FOUND'
  | 'TRANSACTION_NOT_FOUND'
  | 'SAME_ACCOUNT'
  | 'CURRENCY_MISMATCH'
  | 'INSUFFICIENT_FUNDS'
  | 'ALREADY_REVERSED'
  | 'NOT_REVERSIBLE'
  | 'IDEMPOTENCY_KEY_REUSED'
  | 'DELIVERY_NOT_FOUND'
  | 'DELIVERY_PENDING';

/** A business rule said no. Knows nothing about HTTP; the exception filter picks the status. */
export class LedgerError extends Error {
  constructor(
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = 'LedgerError';
  }
}

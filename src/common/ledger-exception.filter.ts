import { type ArgumentsHost, Catch, HttpStatus } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import type { Response } from 'express';
import { QueryFailedError } from 'typeorm';
import { type ErrorCode, LedgerError } from './errors.js';

const STATUS: Record<ErrorCode, HttpStatus> = {
  ACCOUNT_NOT_FOUND: HttpStatus.NOT_FOUND,
  TRANSACTION_NOT_FOUND: HttpStatus.NOT_FOUND,
  SAME_ACCOUNT: HttpStatus.UNPROCESSABLE_ENTITY,
  CURRENCY_MISMATCH: HttpStatus.UNPROCESSABLE_ENTITY,
  INSUFFICIENT_FUNDS: HttpStatus.UNPROCESSABLE_ENTITY,
  NOT_REVERSIBLE: HttpStatus.UNPROCESSABLE_ENTITY,
  IDEMPOTENCY_KEY_REUSED: HttpStatus.UNPROCESSABLE_ENTITY,
  ALREADY_REVERSED: HttpStatus.CONFLICT,
  DELIVERY_NOT_FOUND: HttpStatus.NOT_FOUND,
  DELIVERY_PENDING: HttpStatus.CONFLICT,
};

const PG_LOCK_NOT_AVAILABLE = '55P03';

@Catch()
export class LedgerExceptionFilter extends BaseExceptionFilter {
  override catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();

    if (exception instanceof LedgerError) {
      const statusCode = STATUS[exception.code];
      response
        .status(statusCode)
        .json({ statusCode, code: exception.code, message: exception.message });
      return;
    }

    // Waited too long for a busy account. Nothing was written, so the client can retry with the same key.
    if (isLockTimeout(exception)) {
      const statusCode = HttpStatus.SERVICE_UNAVAILABLE;
      response.status(statusCode).header('Retry-After', '1').json({
        statusCode,
        code: 'LEDGER_BUSY',
        message: 'The account is busy. Retry with the same Idempotency-Key.',
      });
      return;
    }

    super.catch(exception, host);
  }
}

function isLockTimeout(exception: unknown): boolean {
  return (
    exception instanceof QueryFailedError &&
    (exception.driverError as { code?: string }).code === PG_LOCK_NOT_AVAILABLE
  );
}

import { BadRequestException, createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { Request } from 'express';

/** Injects the Idempotency-Key header, or rejects the request if it is missing or malformed. */
export const IdempotencyKeyHeader = createParamDecorator(
  (_: unknown, context: ExecutionContext): string => {
    const key = context.switchToHttp().getRequest<Request>().header('idempotency-key');
    if (!key || !/^[\x21-\x7e]{1,255}$/.test(key)) {
      throw new BadRequestException(
        'The Idempotency-Key header is required: 1 to 255 printable characters without spaces',
      );
    }
    return key;
  },
);

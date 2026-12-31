import { Body, Controller, Get, Param, ParseUUIDPipe, Post, Res } from '@nestjs/common';
import { ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { IdempotencyKeyHeader } from './idempotency-key.decorator.js';
import { type LedgerResult, LedgerService } from './ledger.service.js';
import { TransactionResponse, TransferRequest } from './transfers.dto.js';

const IDEMPOTENCY_HEADER = {
  name: 'Idempotency-Key',
  required: true,
  description: 'A unique value per intended operation. Send the same one when retrying.',
};

@ApiTags('transfers')
@Controller('transfers')
export class TransfersController {
  constructor(private readonly ledger: LedgerService) {}

  @Post()
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiCreatedResponse({ type: TransactionResponse })
  async transfer(
    @Body() body: TransferRequest,
    @IdempotencyKeyHeader() key: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<TransactionResponse> {
    const result = await this.ledger.transfer(
      {
        // Postgres returns ids in lower case, so compare in lower case too.
        fromAccountId: body.fromAccountId.toLowerCase(),
        toAccountId: body.toAccountId.toLowerCase(),
        amount: BigInt(body.amount),
        currency: body.currency,
        description: body.description ?? null,
      },
      key,
    );
    return respond(result, response);
  }

  @Post(':id/reversal')
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiCreatedResponse({ type: TransactionResponse })
  async reverse(
    @Param('id', ParseUUIDPipe) id: string,
    @IdempotencyKeyHeader() key: string,
    @Res({ passthrough: true }) response: Response,
  ): Promise<TransactionResponse> {
    return respond(await this.ledger.reverse(id.toLowerCase(), key), response);
  }

  @Get(':id')
  @ApiOkResponse({ type: TransactionResponse })
  async get(@Param('id', ParseUUIDPipe) id: string): Promise<TransactionResponse> {
    return TransactionResponse.from(await this.ledger.get(id));
  }
}

/** A replay gets the same status and body as the original; only this header tells them apart. */
function respond(result: LedgerResult, response: Response): TransactionResponse {
  response.header('Idempotency-Replayed', String(result.replayed));
  return TransactionResponse.from(result);
}

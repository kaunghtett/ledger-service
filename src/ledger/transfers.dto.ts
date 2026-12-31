import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsOptional, IsString, IsUUID, Length, Matches } from 'class-validator';
import type { TransactionKind } from './ledger-transaction.entity.js';
import type { TransactionWithPostings } from './ledger.service.js';

export class TransferRequest {
  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  fromAccountId: string;

  @ApiProperty({ format: 'uuid' })
  @IsUUID()
  toAccountId: string;

  @ApiProperty({
    description: 'Minor units (cents) as a string, because JSON numbers lose precision',
    example: '2500',
  })
  @IsString()
  @Matches(/^[1-9]\d{0,14}$/, {
    message: 'amount must be a positive whole number of minor units, sent as a string',
  })
  amount: string;

  @ApiProperty({ description: 'Must match both accounts', example: 'USD' })
  @Matches(/^[A-Z]{3}$/, { message: 'currency must be a three-letter code such as USD' })
  currency: string;

  @ApiPropertyOptional({ example: 'Lunch' })
  @IsOptional()
  @IsString()
  @Length(1, 200)
  description?: string;
}

class PostingResponse {
  @ApiProperty() accountId: string;
  @ApiProperty({ example: '-2500' }) amount: string;
  @ApiProperty({ example: '7500' }) balanceAfter: string;
}

export class TransactionResponse {
  @ApiProperty() id: string;
  @ApiProperty({ enum: ['transfer', 'reversal'] }) kind: TransactionKind;
  @ApiProperty() currency: string;
  @ApiProperty({ type: String, nullable: true }) description: string | null;
  @ApiProperty({ type: String, nullable: true }) reversesTransactionId: string | null;
  @ApiProperty({ type: [PostingResponse] }) postings: PostingResponse[];
  @ApiProperty() createdAt: string;

  static from({ transaction, postings }: TransactionWithPostings): TransactionResponse {
    return {
      id: transaction.id,
      kind: transaction.kind,
      currency: transaction.currency,
      description: transaction.description,
      reversesTransactionId: transaction.reversesTransactionId,
      postings: postings.map(({ accountId, amount, balanceAfter }) => ({
        accountId,
        amount: amount.toString(),
        balanceAfter: balanceAfter.toString(),
      })),
      createdAt: transaction.createdAt.toISOString(),
    };
  }
}

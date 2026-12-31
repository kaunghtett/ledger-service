import { ApiProperty } from '@nestjs/swagger';
import { IsIn, IsString, Length, Matches } from 'class-validator';
import type { Posting } from '../ledger/posting.entity.js';
import { type Account, ACCOUNT_TYPES, type AccountType } from './account.entity.js';

export class OpenAccountRequest {
  @ApiProperty({ example: 'Alice' })
  @IsString()
  @Length(1, 100)
  name: string;

  @ApiProperty({ enum: ACCOUNT_TYPES, example: 'customer' })
  @IsIn(ACCOUNT_TYPES)
  type: AccountType;

  @ApiProperty({ example: 'USD' })
  @Matches(/^[A-Z]{3}$/, { message: 'currency must be a three-letter code such as USD' })
  currency: string;
}

export class AccountResponse {
  @ApiProperty() id: string;
  @ApiProperty() name: string;
  @ApiProperty({ enum: ACCOUNT_TYPES }) type: AccountType;
  @ApiProperty() currency: string;
  @ApiProperty({ description: 'Minor units (cents), as a string', example: '10000' })
  balance: string;
  @ApiProperty() createdAt: string;

  static from(account: Account): AccountResponse {
    return {
      id: account.id,
      name: account.name,
      type: account.type,
      currency: account.currency,
      balance: account.balance.toString(),
      createdAt: account.createdAt.toISOString(),
    };
  }
}

export class AccountEntryResponse {
  @ApiProperty() id: string;
  @ApiProperty() transactionId: string;
  @ApiProperty({ description: 'Positive is money in, negative is money out', example: '-2500' })
  amount: string;
  @ApiProperty({ example: '7500' }) balanceAfter: string;
  @ApiProperty() createdAt: string;

  static from(posting: Posting): AccountEntryResponse {
    return {
      id: posting.id,
      transactionId: posting.transactionId,
      amount: posting.amount.toString(),
      balanceAfter: posting.balanceAfter.toString(),
      createdAt: posting.createdAt.toISOString(),
    };
  }
}

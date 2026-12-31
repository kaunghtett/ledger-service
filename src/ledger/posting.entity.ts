import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { bigintTransformer } from '../common/bigint.transformer.js';

/** One side of a transaction. The postings of a transaction always add up to zero. */
@Entity('postings')
export class Posting {
  @PrimaryGeneratedColumn('identity', { type: 'bigint', generatedIdentity: 'ALWAYS' })
  id: string;

  @Column('uuid', { name: 'transaction_id' })
  transactionId: string;

  @Column('uuid', { name: 'account_id' })
  accountId: string;

  @Column('text')
  currency: string;

  /** Minor units. Positive is money into the account, negative is money out. */
  @Column('bigint', { transformer: bigintTransformer })
  amount: bigint;

  @Column('bigint', { name: 'balance_after', transformer: bigintTransformer })
  balanceAfter: bigint;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

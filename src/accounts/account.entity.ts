import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';
import { bigintTransformer } from '../common/bigint.transformer.js';

/**
 * customer: may never go below zero.
 * system:   the outside world (cash in, fees, settlement). May go negative.
 */
export const ACCOUNT_TYPES = ['customer', 'system'] as const;
export type AccountType = (typeof ACCOUNT_TYPES)[number];

@Entity('accounts')
export class Account {
  @PrimaryColumn('uuid')
  id: string;

  @Column('text')
  name: string;

  @Column('text')
  type: AccountType;

  @Column('text')
  currency: string;

  /** Cached sum of this account's postings, in minor units. Only changed while the row is locked. */
  @Column('bigint', { transformer: bigintTransformer })
  balance: bigint;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

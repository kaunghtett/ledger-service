import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

export type TransactionKind = 'transfer' | 'reversal';

@Entity('ledger_transactions')
export class LedgerTransaction {
  @PrimaryColumn('uuid')
  id: string;

  @Column('text')
  kind: TransactionKind;

  @Column('text')
  currency: string;

  @Column('text', { nullable: true })
  description: string | null;

  @Column('uuid', { name: 'reverses_transaction_id', nullable: true })
  reversesTransactionId: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

import { Column, CreateDateColumn, Entity, PrimaryGeneratedColumn } from 'typeorm';

export type LedgerEventType = 'account.opened' | 'transfer.posted' | 'transfer.reversed';

/** Written in the same database transaction as the change it describes. Never updated or deleted. */
@Entity('ledger_events')
export class LedgerEvent {
  @PrimaryGeneratedColumn('identity', { type: 'bigint', generatedIdentity: 'ALWAYS' })
  sequence: string;

  @Column('text')
  type: LedgerEventType;

  @Column('uuid', { name: 'subject_id' })
  subjectId: string;

  @Column('jsonb')
  payload: object;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

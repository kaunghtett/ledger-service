import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

export type WebhookType = 'payment.received' | 'payment.reversed';
export type DeliveryStatus = 'pending' | 'delivered' | 'failed';

export interface WebhookData {
  accountId: string;
  transactionId: string;
  reversesTransactionId: string | null;
  amount: string;
  currency: string;
  description: string | null;
}

/** One message for one merchant. Its id never changes between attempts, so repeats can be spotted. */
@Entity('webhook_deliveries')
export class WebhookDelivery {
  @PrimaryColumn('uuid')
  id: string;

  @Column('uuid', { name: 'account_id' })
  accountId: string;

  @Column('uuid', { name: 'transaction_id' })
  transactionId: string;

  @Column('text')
  type: WebhookType;

  @Column('jsonb')
  data: WebhookData;

  @Column('text')
  status: DeliveryStatus;

  @Column('integer')
  attempts: number;

  @Column('timestamptz', { name: 'next_attempt_at' })
  nextAttemptAt: Date;

  @Column('text', { name: 'last_error', nullable: true })
  lastError: string | null;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

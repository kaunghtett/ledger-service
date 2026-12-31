import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

/** Where a merchant wants to hear about payments into its account. */
@Entity('webhook_endpoints')
export class WebhookEndpoint {
  @PrimaryColumn('uuid', { name: 'account_id' })
  accountId: string;

  @Column('text')
  url: string;

  @Column('text')
  secret: string;

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}

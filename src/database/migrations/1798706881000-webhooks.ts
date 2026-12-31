import type { MigrationInterface, QueryRunner } from 'typeorm';

export class Webhooks1798706881000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE webhook_endpoints (
        account_id uuid PRIMARY KEY REFERENCES accounts (id),
        url        text NOT NULL,
        secret     text NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );

      -- The outbox. A row is inserted in the same database transaction as the payment it reports.
      CREATE TABLE webhook_deliveries (
        id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
        account_id      uuid NOT NULL REFERENCES webhook_endpoints (account_id),
        transaction_id  uuid NOT NULL REFERENCES ledger_transactions (id),
        type            text NOT NULL,
        data            jsonb NOT NULL,
        status          text NOT NULL DEFAULT 'pending'
          CHECK (status IN ('pending', 'delivered', 'failed')),
        attempts        integer NOT NULL DEFAULT 0,
        next_attempt_at timestamptz NOT NULL DEFAULT now(),
        last_error      text,
        created_at      timestamptz NOT NULL DEFAULT now(),
        UNIQUE (transaction_id, account_id)
      );
      CREATE INDEX webhook_deliveries_due ON webhook_deliveries (next_attempt_at)
        WHERE status = 'pending';
      CREATE INDEX webhook_deliveries_history ON webhook_deliveries (account_id, created_at DESC);
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query('DROP TABLE webhook_deliveries, webhook_endpoints');
  }
}

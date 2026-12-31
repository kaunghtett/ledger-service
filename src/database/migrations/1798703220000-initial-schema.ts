import type { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Plain SQL rather than generated from the entities. The rules that protect the money (balanced, append-only, never
 * overdrawn, reversed once) live in the database, so they hold even if application code has a bug.
 */
export class InitialSchema1798703220000 implements MigrationInterface {
  async up(runner: QueryRunner): Promise<void> {
    await runner.query(`
      CREATE TABLE accounts (
        id         uuid PRIMARY KEY,
        name       text NOT NULL,
        type       text NOT NULL CHECK (type IN ('customer', 'system')),
        currency   text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
        balance    bigint NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now(),
        UNIQUE (id, currency),
        CONSTRAINT customer_balance_not_negative CHECK (type = 'system' OR balance >= 0)
      );

      CREATE TABLE ledger_transactions (
        id                      uuid PRIMARY KEY,
        kind                    text NOT NULL CHECK (kind IN ('transfer', 'reversal')),
        currency                text NOT NULL,
        description             text,
        reverses_transaction_id uuid UNIQUE REFERENCES ledger_transactions (id),
        created_at              timestamptz NOT NULL DEFAULT now(),
        UNIQUE (id, currency),
        CHECK ((kind = 'reversal') = (reverses_transaction_id IS NOT NULL))
      );

      -- The two composite foreign keys force transaction, posting and account to share one currency.
      CREATE TABLE postings (
        id             bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        transaction_id uuid NOT NULL,
        account_id     uuid NOT NULL,
        currency       text NOT NULL,
        amount         bigint NOT NULL CHECK (amount <> 0),
        balance_after  bigint NOT NULL,
        created_at     timestamptz NOT NULL DEFAULT now(),
        UNIQUE (transaction_id, account_id),
        FOREIGN KEY (transaction_id, currency) REFERENCES ledger_transactions (id, currency),
        FOREIGN KEY (account_id, currency) REFERENCES accounts (id, currency)
      );
      CREATE INDEX postings_account_history ON postings (account_id, id DESC);

      -- Deferred, because the key is claimed before the transaction row is written.
      CREATE TABLE idempotency_keys (
        key            text PRIMARY KEY,
        request_hash   text NOT NULL,
        transaction_id uuid NOT NULL
          REFERENCES ledger_transactions (id) DEFERRABLE INITIALLY DEFERRED,
        created_at     timestamptz NOT NULL DEFAULT now()
      );

      CREATE TABLE ledger_events (
        sequence   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        type       text NOT NULL,
        subject_id uuid NOT NULL,
        payload    jsonb NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now()
      );
    `);

    await runner.query(`
      CREATE FUNCTION reject_change() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN
        RAISE EXCEPTION '% is append-only', TG_TABLE_NAME USING ERRCODE = 'restrict_violation';
      END $$;
    `);
    for (const table of ['ledger_transactions', 'postings', 'ledger_events']) {
      await runner.query(`
        CREATE TRIGGER ${table}_append_only
          BEFORE UPDATE OR DELETE OR TRUNCATE ON ${table}
          FOR EACH STATEMENT EXECUTE FUNCTION reject_change();
      `);
    }

    // Checked at COMMIT: a transaction is only complete once all of its postings are in.
    await runner.query(`
      CREATE FUNCTION assert_balanced() RETURNS trigger LANGUAGE plpgsql AS $$
      DECLARE
        checked_id uuid;
        legs       integer;
        total      numeric;
      BEGIN
        IF TG_TABLE_NAME = 'postings' THEN
          checked_id := NEW.transaction_id;
        ELSE
          checked_id := NEW.id;
        END IF;

        SELECT count(*), COALESCE(sum(amount), 0) INTO legs, total
          FROM postings WHERE transaction_id = checked_id;

        IF legs < 2 OR total <> 0 THEN
          RAISE EXCEPTION 'transaction % is not balanced: % postings, total %', checked_id, legs, total
            USING ERRCODE = 'check_violation';
        END IF;
        RETURN NULL;
      END $$;

      CREATE CONSTRAINT TRIGGER ledger_transactions_balanced
        AFTER INSERT ON ledger_transactions DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION assert_balanced();

      CREATE CONSTRAINT TRIGGER postings_balanced
        AFTER INSERT ON postings DEFERRABLE INITIALLY DEFERRED
        FOR EACH ROW EXECUTE FUNCTION assert_balanced();
    `);
  }

  async down(runner: QueryRunner): Promise<void> {
    await runner.query(`
      DROP TABLE ledger_events, idempotency_keys, postings, ledger_transactions, accounts;
      DROP FUNCTION assert_balanced();
      DROP FUNCTION reject_change();
    `);
  }
}

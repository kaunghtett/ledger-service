import { setTimeout as sleep } from 'node:timers/promises';
import { Logger } from '@nestjs/common';
import type { DataSource } from 'typeorm';
import type { Config } from '../config.js';
import { postToMerchant } from './post-to-merchant.js';
import { signedHeaders } from './signature.js';
import type { WebhookData, WebhookType } from './webhook-delivery.entity.js';

export interface ClaimedDelivery {
  id: string;
  type: WebhookType;
  data: WebhookData;
  attempts: number;
  createdAt: Date;
  url: string;
  secret: string;
}

export const MAX_ATTEMPTS = 8;
const BATCH_SIZE = 20;
const TIMEOUT_MS = 5_000;
/** Longer than any attempt can take. After a crash, another worker takes over when it runs out. */
const LEASE_SECONDS = 30;
const IDLE_MS = 1_000;

/** Sends queued webhooks at least once each. Any number of workers can run side by side. */
export class WebhookWorker {
  private readonly logger = new Logger(WebhookWorker.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly config: Pick<Config, 'webhookRetryBaseMs' | 'webhookAllowPrivateHosts'>,
  ) {}

  /** Runs until the signal is aborted, and finishes the batch in hand before it returns. */
  async run(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      let sent = 0;
      try {
        sent = await this.runOnce();
      } catch (error) {
        this.logger.error(error); // for example, the database is restarting
      }
      if (sent === 0) await sleep(IDLE_MS, undefined, { signal }).catch(() => undefined);
    }
  }

  async runOnce(): Promise<number> {
    const deliveries = await this.claim();
    await Promise.all(deliveries.map((delivery) => this.deliver(delivery)));
    return deliveries.length;
  }

  /**
   * Takes due deliveries by moving their next attempt past the lease, then commits, so that no
   * database transaction stays open while a merchant is slow to answer. SKIP LOCKED makes workers
   * pass over rows that another worker is claiming, instead of waiting or taking them twice.
   */
  async claim(): Promise<ClaimedDelivery[]> {
    const [rows] = await this.dataSource.query<[ClaimedDelivery[], number]>(
      `WITH due AS MATERIALIZED (
         SELECT id FROM webhook_deliveries
          WHERE status = 'pending' AND next_attempt_at <= now()
          ORDER BY next_attempt_at
          LIMIT $1
            FOR UPDATE SKIP LOCKED
       )
       UPDATE webhook_deliveries d
          SET attempts = d.attempts + 1,
              next_attempt_at = now() + make_interval(secs => $2)
         FROM due, webhook_endpoints e
        WHERE d.id = due.id AND e.account_id = d.account_id
      RETURNING d.id, d.type, d.data, d.attempts, d.created_at AS "createdAt", e.url, e.secret`,
      [BATCH_SIZE, LEASE_SECONDS],
    );
    return rows;
  }

  private async deliver(delivery: ClaimedDelivery): Promise<void> {
    const { id, type, data, createdAt, url, secret } = delivery;
    const body = JSON.stringify({ type, timestamp: createdAt.toISOString(), data });
    try {
      await postToMerchant(
        url,
        { body, headers: signedHeaders(secret, { id, body, sentAt: new Date() }) },
        { timeoutMs: TIMEOUT_MS, allowPrivateHosts: this.config.webhookAllowPrivateHosts },
      );
    } catch (error) {
      await this.recordFailure(delivery, describe(error));
      return;
    }
    await this.record(delivery, `status = 'delivered', last_error = NULL`);
  }

  private async recordFailure(delivery: ClaimedDelivery, reason: string): Promise<void> {
    this.logger.warn(`Webhook ${delivery.id}, attempt ${delivery.attempts}: ${reason}`);
    if (delivery.attempts >= MAX_ATTEMPTS) {
      await this.record(delivery, `status = 'failed', last_error = $3`, [reason]);
      return;
    }
    await this.record(
      delivery,
      `last_error = $3, next_attempt_at = now() + make_interval(secs => $4)`,
      [reason, retryDelayMs(delivery.attempts, this.config.webhookRetryBaseMs) / 1000],
    );
  }

  /** Matches on the attempt number, so a worker that lost its lease cannot overwrite a newer result. */
  private async record(
    { id, attempts }: ClaimedDelivery,
    change: string,
    values: unknown[] = [],
  ): Promise<void> {
    await this.dataSource.query(
      `UPDATE webhook_deliveries SET ${change} WHERE id = $1 AND attempts = $2 AND status = 'pending'`,
      [id, attempts, ...values],
    );
  }
}

/** Three times longer after each failure, plus up to 20% so that retries do not arrive in waves. */
export function retryDelayMs(attempts: number, baseMs: number): number {
  return baseMs * 3 ** (attempts - 1) * (1 + Math.random() * 0.2);
}

function describe(error: unknown): string {
  if (!(error instanceof Error)) return 'Unknown error';
  if (error.name === 'AbortError' || error.name === 'TimeoutError') {
    return 'The merchant did not answer in time';
  }
  return error.message || (error as NodeJS.ErrnoException).code || error.name;
}

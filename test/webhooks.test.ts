import { createHmac, randomUUID } from 'node:crypto';
import { createServer, type IncomingHttpHeaders, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { postToMerchant } from '../src/webhooks/post-to-merchant.js';
import { MAX_ATTEMPTS, retryDelayMs, WebhookWorker } from '../src/webhooks/webhook-worker.js';
import type { WebhookDeliveryResponse, WebhookResponse } from '../src/webhooks/webhooks.dto.js';
import { TestApi, times } from './support.js';

interface Received {
  headers: IncomingHttpHeaders;
  body: string;
}

const WORKER_CONFIG = { webhookRetryBaseMs: 60_000, webhookAllowPrivateHosts: true };

let api: TestApi;
let worker: WebhookWorker;
let merchant: Server;
let merchantUrl: string;
let received: Received[] = [];
let answer: number | 'nothing' = 200;

beforeAll(async () => {
  api = await TestApi.start();
  worker = new WebhookWorker(api.db, WORKER_CONFIG);
  merchant = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      received.push({ headers: request.headers, body });
      if (answer !== 'nothing') response.writeHead(answer, { location: '/elsewhere' }).end();
    });
  });
  await new Promise<void>((resolve) => merchant.listen(0, '127.0.0.1', resolve));
  merchantUrl = `http://127.0.0.1:${(merchant.address() as AddressInfo).port}/hook`;
});
afterEach(async () => {
  received = [];
  answer = 200;
  await api.db.query(`UPDATE webhook_deliveries SET status = 'failed' WHERE status = 'pending'`);
});
afterAll(async () => {
  merchant.closeAllConnections();
  merchant.close();
  await api.stop();
});

async function openShop(url = merchantUrl): Promise<{ shop: string; secret: string }> {
  const shop = await api.openAccount();
  const { body } = await api.put<WebhookResponse>(`/accounts/${shop}/webhook`, { url });
  return { shop, secret: body.secret };
}

async function deliveries(shop: string): Promise<WebhookDeliveryResponse[]> {
  return (await api.get<WebhookDeliveryResponse[]>(`/accounts/${shop}/webhook-deliveries`)).body;
}

/** Skips the waiting time, as if the next attempt were due now. */
const makeDue = () =>
  api.db.query(`UPDATE webhook_deliveries SET next_attempt_at = now() WHERE status = 'pending'`);

describe('webhooks', () => {
  it('tells the merchant about a payment, signed and without private details', async () => {
    const { shop, secret } = await openShop();
    const alice = await api.openFundedAccount('10000');
    const { body: payment } = await api.transfer(alice, shop, '2500', { description: 'Order 7' });

    await worker.runOnce();

    expect(received).toHaveLength(1);
    const { headers, body } = received[0]!;
    const signed = `${String(headers['webhook-id'])}.${String(headers['webhook-timestamp'])}.${body}`;
    const key = Buffer.from(secret.replace('whsec_', ''), 'base64');
    expect(headers['webhook-signature']).toBe(
      `v1,${createHmac('sha256', key).update(signed).digest('base64')}`,
    );
    expect(JSON.parse(body)).toEqual({
      type: 'payment.received',
      timestamp: expect.any(String) as string,
      data: {
        accountId: shop,
        transactionId: payment.id,
        reversesTransactionId: null,
        amount: '2500',
        currency: 'USD',
        description: 'Order 7',
      },
    });
    expect(body).not.toContain(alice);
    expect(await deliveries(shop)).toMatchObject([{ status: 'delivered', attempts: 1 }]);
  });

  it('tells the merchant when a payment is reversed', async () => {
    const { shop } = await openShop();
    const alice = await api.openFundedAccount('100');
    const { body: payment } = await api.transfer(alice, shop, '40');
    await worker.runOnce();
    await api.reverse(payment.id);
    await worker.runOnce();

    expect(received.map(({ body }) => JSON.parse(body) as unknown)).toMatchObject([
      { type: 'payment.received', data: { amount: '40' } },
      { type: 'payment.reversed', data: { amount: '40', reversesTransactionId: payment.id } },
    ]);
  });

  it('queues nothing for a refused payment, a repeat, or money going out', async () => {
    const { shop } = await openShop();
    const alice = await api.openFundedAccount('100');
    const key = randomUUID();

    await api.transfer(alice, shop, '101');
    await times(10, () => api.transfer(alice, shop, '10', { key }));
    await api.transfer(shop, alice, '5');

    expect(await deliveries(shop)).toHaveLength(1);
  });

  it('does not save a payment whose message cannot be saved', async () => {
    const { shop } = await openShop();
    const alice = await api.openFundedAccount('100');

    await api.db.transaction(async (manager) => {
      await manager.query('LOCK TABLE webhook_deliveries IN SHARE MODE'); // blocks inserts
      expect((await api.transfer(alice, shop, '10')).status).toBe(503);
    });

    expect(await api.balance(shop)).toBe('0');
    expect(await deliveries(shop)).toEqual([]);
  });

  it.each([500, 404, 302, 'nothing'] as const)('tries again after the merchant answers %s', async (bad) => {
    const { shop } = await openShop();
    const alice = await api.openFundedAccount('100');
    await api.transfer(alice, shop, '10');

    answer = bad;
    await worker.runOnce();
    const [failed] = await deliveries(shop);
    expect(failed).toMatchObject({ status: 'pending', attempts: 1 });
    expect(failed!.lastError).toMatch(bad === 'nothing' ? /in time/ : String(bad));
    expect(await worker.runOnce()).toBe(0); // it waits first

    answer = 200;
    await makeDue();
    await worker.runOnce();
    expect(await deliveries(shop)).toMatchObject([
      { status: 'delivered', attempts: 2, lastError: null },
    ]);
    expect(received).toHaveLength(2);
    expect(received[1]!.headers['webhook-id']).toBe(received[0]!.headers['webhook-id']);
    expect(received[1]!.body).toBe(received[0]!.body);
  });

  it('gives up after the last attempt, and can be resent by hand', async () => {
    const { shop } = await openShop();
    const alice = await api.openFundedAccount('100');
    await api.transfer(alice, shop, '10');

    answer = 500;
    for (let i = 0; i < MAX_ATTEMPTS; i++) {
      await makeDue();
      await worker.runOnce();
    }
    const [failed] = await deliveries(shop);
    expect(failed).toMatchObject({ status: 'failed', attempts: MAX_ATTEMPTS, nextAttemptAt: null });
    await makeDue();
    expect(await worker.runOnce()).toBe(0);

    answer = 200;
    const path = `/webhook-deliveries/${failed!.id}/resend`;
    expect((await api.post(path, {})).status).toBe(202);
    expect((await api.post(path, {})).body.code).toBe('DELIVERY_PENDING');
    await worker.runOnce();
    expect(await deliveries(shop)).toMatchObject([{ status: 'delivered', attempts: 1 }]);
    expect((await api.post(`/webhook-deliveries/${randomUUID()}/resend`, {})).status).toBe(404);
  });

  it('hands a message to another worker when the first one crashes', async () => {
    const { shop } = await openShop();
    const alice = await api.openFundedAccount('100');
    await api.transfer(alice, shop, '10');

    const [abandoned] = await worker.claim(); // took the message, then died before sending it
    expect(abandoned).toBeDefined();
    const other = new WebhookWorker(api.db, WORKER_CONFIG);
    expect(await other.runOnce()).toBe(0); // the first worker may still be busy

    await makeDue(); // its time runs out
    expect(await other.runOnce()).toBe(1);
    expect(await deliveries(shop)).toMatchObject([{ status: 'delivered', attempts: 2 }]);
  });

  it('sends each message once when several workers run together', async () => {
    const { shop } = await openShop();
    const alice = await api.openFundedAccount('1000');
    await times(60, () => api.transfer(alice, shop, '1'));

    const workers = Array.from({ length: 4 }, () => new WebhookWorker(api.db, WORKER_CONFIG));
    await Promise.all(
      workers.map(async (each) => {
        while ((await each.runOnce()) > 0);
      }),
    );

    expect(received).toHaveLength(60);
    expect(new Set(received.map(({ headers }) => headers['webhook-id'])).size).toBe(60);
  });

  it('waits three times longer after each failure', () => {
    const waits = [1, 2, 3].map((attempt) => retryDelayMs(attempt, 1000));
    [1000, 3000, 9000].forEach((minimum, index) => {
      expect(waits[index]).toBeGreaterThanOrEqual(minimum);
      expect(waits[index]).toBeLessThanOrEqual(minimum * 1.2);
    });
  });
});

describe('merchant addresses', () => {
  const post = (url: string) =>
    postToMerchant(url, { body: '{}', headers: {} }, { timeoutMs: 2000, allowPrivateHosts: false });

  it.each([
    'https://127.0.0.1/',
    'https://10.1.2.3/',
    'https://169.254.169.254/latest/meta-data',
    'https://2130706433/', // 127.0.0.1 written as one number
    'https://[::1]/',
    'https://[::ffff:10.0.0.1]/',
    'https://[fd00::1]/',
    'https://localhost/', // a name that resolves to a private address
  ])('refuses %s', async (url) => {
    await expect(post(url)).rejects.toThrow('private network');
  });

  it('refuses plain http', async () => {
    await expect(post(merchantUrl)).rejects.toThrow('must use https');
    expect(received).toEqual([]);
  });
});

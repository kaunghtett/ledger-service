import 'reflect-metadata';
import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { DataSource } from 'typeorm';
import type { AccountResponse } from '../src/accounts/accounts.dto.js';
import { type Config, loadConfig } from '../src/config.js';
import { createApp } from '../src/create-app.js';
import type { TransactionResponse } from '../src/ledger/transfers.dto.js';

export function testConfig(overrides: Partial<Config> = {}): Config {
  const databaseUrl = process.env.TEST_DATABASE_URL;
  if (!databaseUrl) throw new Error('TEST_DATABASE_URL is required');
  const redisUrl = process.env.TEST_REDIS_URL;
  if (!redisUrl) throw new Error('TEST_REDIS_URL is required');
  return { ...loadConfig({ DATABASE_URL: databaseUrl, REDIS_URL: redisUrl }), ...overrides };
}

export interface ApiResult<T> {
  status: number;
  headers: Record<string, string>;
  body: T & { code?: string; message?: string | string[] };
}

export interface TransferOptions {
  key?: string;
  currency?: string;
  description?: string;
}

/** A running API on a real port, with real HTTP requests against it. */
export class TestApi {
  private constructor(
    private readonly app: INestApplication,
    readonly db: DataSource,
  ) {}

  static async start(overrides: Partial<Config> = {}): Promise<TestApi> {
    const app = await createApp(testConfig(overrides), ['error']);
    await app.listen(0);
    return new TestApi(app, app.get(DataSource));
  }

  stop(): Promise<void> {
    return this.app.close();
  }

  async get<T>(path: string): Promise<ApiResult<T>> {
    return (await request(this.app.getHttpServer() as Server).get(path));
  }

  async post<T>(path: string, body: object, key?: string): Promise<ApiResult<T>> {
    const call = request(this.app.getHttpServer() as Server).post(path);
    if (key) call.set('Idempotency-Key', key);
    return (await call.send(body));
  }

  async put<T>(path: string, body: object): Promise<ApiResult<T>> {
    return await request(this.app.getHttpServer() as Server).put(path).send(body);
  }

  async openAccount(type: 'customer' | 'system' = 'customer', currency = 'USD'): Promise<string> {
    const { body } = await this.post<AccountResponse>('/accounts', { name: 'Test', type, currency });
    return body.id;
  }

  /** A customer account holding `amount`, paid in from a fresh system account. */
  async openFundedAccount(amount: string, currency = 'USD'): Promise<string> {
    const source = await this.openAccount('system', currency);
    const account = await this.openAccount('customer', currency);
    const { status } = await this.transfer(source, account, amount, { currency });
    if (status !== 201) throw new Error(`Funding failed with ${status}`);
    return account;
  }

  transfer(
    fromAccountId: string,
    toAccountId: string,
    amount: string,
    { key = randomUUID(), currency = 'USD', description }: TransferOptions = {},
  ): Promise<ApiResult<TransactionResponse>> {
    return this.post(
      '/transfers',
      { fromAccountId, toAccountId, amount, currency, description },
      key,
    );
  }

  reverse(transferId: string, key: string = randomUUID()): Promise<ApiResult<TransactionResponse>> {
    return this.post(`/transfers/${transferId}/reversal`, {}, key);
  }

  async balance(accountId: string): Promise<string> {
    return (await this.get<AccountResponse>(`/accounts/${accountId}`)).body.balance;
  }
}

export function countByStatus(results: { status: number }[]): Record<number, number> {
  const counts: Record<number, number> = {};
  for (const { status } of results) counts[status] = (counts[status] ?? 0) + 1;
  return counts;
}

export function times<T>(count: number, action: (index: number) => Promise<T>): Promise<T[]> {
  return Promise.all(Array.from({ length: count }, (_, index) => action(index)));
}

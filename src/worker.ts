import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { loadConfig } from './config.js';
import { dataSourceOptions } from './database/data-source-options.js';
import { WebhookWorker } from './webhooks/webhook-worker.js';

const config = loadConfig();
const stop = new AbortController();
for (const signal of ['SIGTERM', 'SIGINT'] as const) process.once(signal, () => stop.abort());

const dataSource = await new DataSource(dataSourceOptions(config)).initialize();
await new WebhookWorker(dataSource, config).run(stop.signal);
await dataSource.destroy();

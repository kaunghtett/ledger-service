import 'reflect-metadata';
import { DataSource } from 'typeorm';
import { loadConfig } from '../config.js';
import { dataSourceOptions } from './data-source-options.js';

const dataSource = new DataSource(dataSourceOptions(loadConfig()));
await dataSource.initialize();
try {
  const applied = await dataSource.runMigrations();
  console.log(applied.length ? `Applied: ${applied.map((m) => m.name).join(', ')}` : 'Up to date');
} finally {
  await dataSource.destroy();
}

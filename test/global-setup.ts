import { DataSource } from 'typeorm';
import { dataSourceOptions } from '../src/database/data-source-options.js';
import { testConfig } from './support.js';

/** Drops and recreates the test database, then runs the real migrations against it. */
export default async function setup(): Promise<void> {
  const config = testConfig();
  const url = new URL(config.databaseUrl);
  const name = url.pathname.slice(1);
  if (!/^\w+_test$/.test(name)) {
    throw new Error(`Refusing to recreate "${name}": the test database name must end in _test`);
  }

  url.pathname = '/postgres';
  const admin = await new DataSource({ type: 'postgres', url: url.toString() }).initialize();
  await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.destroy();

  const database = await new DataSource(dataSourceOptions(config)).initialize();
  await database.runMigrations();
  await database.destroy();
}

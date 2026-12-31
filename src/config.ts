export interface Config {
  port: number;
  databaseUrl: string;
  poolSize: number;
  lockTimeoutMs: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL is required');

  return {
    port: positiveInteger(env, 'PORT', 3000),
    databaseUrl,
    poolSize: positiveInteger(env, 'DB_POOL_SIZE', 10),
    lockTimeoutMs: positiveInteger(env, 'LOCK_TIMEOUT_MS', 5000),
  };
}

function positiveInteger(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value <= 0) {
    throw new Error(`${name} must be a positive integer, got "${raw}"`);
  }
  return value;
}

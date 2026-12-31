export interface Config {
  port: number;
  databaseUrl: string;
  redisUrl: string;
  poolSize: number;
  lockTimeoutMs: number;
  /** Wait after the first failed webhook. Each later wait is three times longer. */
  webhookRetryBaseMs: number;
  /** Lets webhooks use http and private addresses. For local development only. */
  webhookAllowPrivateHosts: boolean;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  return {
    port: positiveInteger(env, 'PORT', 3000),
    databaseUrl: required(env, 'DATABASE_URL'),
    redisUrl: required(env, 'REDIS_URL'),
    poolSize: positiveInteger(env, 'DB_POOL_SIZE', 10),
    lockTimeoutMs: positiveInteger(env, 'LOCK_TIMEOUT_MS', 5000),
    webhookRetryBaseMs: positiveInteger(env, 'WEBHOOK_RETRY_BASE_MS', 30_000),
    webhookAllowPrivateHosts: env.WEBHOOK_ALLOW_PRIVATE_HOSTS === 'true',
  };
}

function required(env: NodeJS.ProcessEnv, name: string): string {
  const value = env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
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

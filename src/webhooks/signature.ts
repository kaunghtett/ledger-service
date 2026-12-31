import { createHmac, randomBytes } from 'node:crypto';

const SECRET_PREFIX = 'whsec_';

export function newSecret(): string {
  return SECRET_PREFIX + randomBytes(32).toString('base64');
}

/**
 * Signs a message the way https://www.standardwebhooks.com describes, so merchants can check it with
 * an existing library. The timestamp is signed too, so an old message cannot be replayed later.
 */
export function signedHeaders(
  secret: string,
  message: { id: string; body: string; sentAt: Date },
): Record<string, string> {
  const timestamp = Math.floor(message.sentAt.getTime() / 1000).toString();
  const signature = createHmac('sha256', Buffer.from(secret.slice(SECRET_PREFIX.length), 'base64'))
    .update(`${message.id}.${timestamp}.${message.body}`)
    .digest('base64');
  return {
    'webhook-id': message.id,
    'webhook-timestamp': timestamp,
    'webhook-signature': `v1,${signature}`,
  };
}

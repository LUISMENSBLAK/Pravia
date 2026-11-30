import { createHmac, timingSafeEqual } from 'node:crypto';

const retryable = new Set(['AI_PROVIDER_INCOMPLETE', 'AI_PLAN_EMPTY', 'AI_PROVIDER_NETWORK_ERROR', 'AI_PROVIDER_TIMEOUT', 'AI_PROVIDER_FAILED', 'AI_REQUEST_ALREADY_COMPLETED', 'AI_RESERVATION_NOT_ACTIVE']);
const signature = (secret: string, messageId: string, attempt: number) => createHmac('sha256', secret).update(`pravia:assistant:retry:${messageId}:${attempt}`).digest('hex');

export function verifyAssistantRetry(value: unknown, messageId: string, secret = process.env.AUTH_JWT_SECRET || '') {
  if (typeof value !== 'string' || !secret) return 0;
  const match = /^([1-3])\.([a-f0-9]{64})$/.exec(value);
  if (!match) return 0;
  const attempt = Number(match[1]);
  return timingSafeEqual(Buffer.from(match[2]), Buffer.from(signature(secret, messageId, attempt))) ? attempt : 0;
}

export function nextAssistantRetry(code: string, messageId: string, attempt: number, secret = process.env.AUTH_JWT_SECRET || '') {
  if (!secret || !messageId || !retryable.has(code) || attempt >= 3) return;
  return `${attempt + 1}.${signature(secret, messageId, attempt + 1)}`;
}

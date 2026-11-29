import { FastifyReply, FastifyRequest } from 'fastify';

interface RateBucket {
  count: number;
  resetAt: number;
}

export const RATE_SWEEP_AT = 5000;
const buckets = new Map<string, RateBucket>();

export function resetRateLimiters() {
  buckets.clear();
}

export function rateLimitEntries() {
  return buckets.size;
}

export function consumeRateLimit(
  key: string,
  max: number,
  windowMs: number,
  now = Date.now()
): { allowed: boolean; retryAfterSec: number } {
  if (buckets.size >= RATE_SWEEP_AT) {
    for (const [k, b] of buckets) {
      if (now >= b.resetAt) buckets.delete(k);
    }
  }
  const existing = buckets.get(key);
  if (!existing || now >= existing.resetAt) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, retryAfterSec: 0 };
  }
  if (existing.count >= max) {
    return { allowed: false, retryAfterSec: Math.max(1, Math.ceil((existing.resetAt - now) / 1000)) };
  }
  existing.count++;
  return { allowed: true, retryAfterSec: 0 };
}

export function createRateLimiter(opts: { scope: string; max: number; windowMs: number }) {
  return async function rateLimitPreHandler(request: FastifyRequest, reply: FastifyReply) {
    const actor = request.authUser?.userId ? `u:${request.authUser.userId}` : `ip:${request.ip}`;
    const { allowed, retryAfterSec } = consumeRateLimit(`${opts.scope}:${actor}`, opts.max, opts.windowMs);
    if (!allowed) {
      return reply
        .status(429)
        .header('Retry-After', String(retryAfterSec))
        .send({ error: `Muitas requisições seguidas. Aguarde ${retryAfterSec}s e tente novamente.` });
    }
  };
}

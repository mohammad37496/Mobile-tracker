import { PolicyError } from './capability-policy.mjs';

/**
 * Rate-limit decision delegated to one atomic store operation. Production
 * adapters should use Redis Lua/transactions or a database atomic upsert;
 * process-local counters are not sufficient across workers/instances.
 */
export async function consumeRateLimit({ key, limit, windowMs, now = Date.now() }, store) {
  if (typeof key !== 'string' || !key.trim()) throw new PolicyError('invalid_rate_limit_key', 'Rate-limit key is required.');
  if (!Number.isSafeInteger(limit) || limit < 1 || !Number.isSafeInteger(windowMs) || windowMs < 1000 || !Number.isSafeInteger(now)) {
    throw new PolicyError('invalid_rate_limit_policy', 'Rate-limit policy is invalid.');
  }
  if (!store || typeof store.consumeAtomically !== 'function') {
    throw new PolicyError('atomic_rate_limit_store_required', 'An atomic rate-limit store is required.');
  }
  const result = await store.consumeAtomically({ key, limit, windowMs, now });
  if (typeof result?.allowed !== 'boolean' || !Number.isSafeInteger(result.remaining) || !Number.isSafeInteger(result.retryAfterSeconds)) {
    throw new PolicyError('invalid_rate_limit_result', 'Rate-limit store returned an invalid result.');
  }
  return Object.freeze({
    allowed: result.allowed,
    limit,
    remaining: Math.max(0, Math.min(limit, result.remaining)),
    retryAfterSeconds: Math.max(1, result.retryAfterSeconds),
  });
}

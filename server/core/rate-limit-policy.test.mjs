import test from 'node:test';
import assert from 'node:assert/strict';
import { consumeRateLimit } from './rate-limit-policy.mjs';

class AtomicMemoryRateLimitStore {
  constructor() { this.hits = new Map(); }

  async consumeAtomically({ key, limit, windowMs, now }) {
    const active = (this.hits.get(key) ?? []).filter((time) => time > now - windowMs);
    const allowed = active.length < limit;
    if (allowed) active.push(now);
    this.hits.set(key, active);
    const retryAfterSeconds = allowed ? 1 : Math.max(1, Math.ceil((active[0] + windowMs - now) / 1000));
    return { allowed, remaining: Math.max(0, limit - active.length), retryAfterSeconds };
  }
}

test('rate limit is enforced independently per principal key', async () => {
  const store = new AtomicMemoryRateLimitStore();
  const policy = { limit: 2, windowMs: 60000, now: 100000 };
  assert.equal((await consumeRateLimit({ ...policy, key: 'device:a' }, store)).allowed, true);
  assert.equal((await consumeRateLimit({ ...policy, key: 'device:a' }, store)).allowed, true);
  assert.equal((await consumeRateLimit({ ...policy, key: 'device:a' }, store)).allowed, false);
  assert.equal((await consumeRateLimit({ ...policy, key: 'device:b' }, store)).allowed, true);
});

test('expired hits leave the sliding window', async () => {
  const store = new AtomicMemoryRateLimitStore();
  await consumeRateLimit({ key: 'account:a', limit: 1, windowMs: 1000, now: 1000 }, store);
  const next = await consumeRateLimit({ key: 'account:a', limit: 1, windowMs: 1000, now: 2001 }, store);
  assert.equal(next.allowed, true);
});

test('concurrent requests share one atomic quota decision', async () => {
  const store = new AtomicMemoryRateLimitStore();
  const policy = { key: 'ip:127.0.0.1', limit: 1, windowMs: 60000, now: 5000 };
  const results = await Promise.all([consumeRateLimit(policy, store), consumeRateLimit(policy, store)]);
  assert.deepEqual(results.map((result) => result.allowed).sort(), [false, true]);
});

test('missing atomic store fails closed', async () => {
  await assert.rejects(() => consumeRateLimit({ key: 'x', limit: 1, windowMs: 1000, now: 1 }, {}), { code: 'atomic_rate_limit_store_required' });
});

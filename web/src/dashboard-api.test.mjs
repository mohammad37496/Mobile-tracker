import test from 'node:test';
import assert from 'node:assert/strict';
import { apiErrorMessage, fetchAllPages } from './dashboard-api.mjs';

test('fetches all pages in order using opaque same-origin cursors', async () => {
  const calls = [];
  const items = await fetchAllPages(async (path) => {
    calls.push(path);
    if (calls.length === 1) return { items: [{ id: 'a' }, { id: 'b' }], nextCursor: 'opaque + cursor' };
    return { items: [{ id: 'c' }], nextCursor: null };
  }, '/owner/devices?limit=100');
  assert.deepEqual(items.map((item) => item.id), ['a', 'b', 'c']);
  assert.equal(calls[1], '/owner/devices?limit=100&cursor=opaque%20%2B%20cursor');
});

test('rejects repeated cursors instead of looping forever', async () => {
  await assert.rejects(fetchAllPages(async () => ({ items: [], nextCursor: 'same' }), '/owner/devices'), /repeated pagination cursor/);
});

test('rejects malformed pages and enforces a finite page bound', async () => {
  await assert.rejects(fetchAllPages(async () => ({ nextCursor: null }), '/owner/devices'), /invalid page/);
  await assert.rejects(fetchAllPages(async () => ({ items: [], nextCursor: 'next' }), '/owner/devices', { maxPages: 1 }), /safety limit/);
});

test('maps authorization, rate-limit and unavailable-service responses to honest UI messages', () => {
  assert.match(apiErrorMessage(401, 'unauthorized'), /درگاه ورود سازمانی/);
  assert.match(apiErrorMessage(401, 'recent_authentication_required'), /احراز هویت تازه/);
  assert.match(apiErrorMessage(400, 'invalid_cursor'), /فهرست را تازه‌سازی/);
  assert.match(apiErrorMessage(409, 'stale_collection_pause'), /نشست دیگری/);
  assert.match(apiErrorMessage(410, 'export_expired'), /درخواست خروجی تازه/);
  assert.equal(apiErrorMessage(409, 'export_not_ready'), '\u062e\u0631\u0648\u062c\u06cc \u0647\u0646\u0648\u0632 \u0622\u0645\u0627\u062f\u0647 \u0646\u06cc\u0633\u062a\u061b \u0648\u0636\u0639\u06cc\u062a \u062f\u0631\u062e\u0648\u0627\u0633\u062a \u0631\u0627 \u06a9\u0645\u06cc \u0628\u0639\u062f \u062f\u0648\u0628\u0627\u0631\u0647 \u0628\u0631\u0631\u0633\u06cc \u06a9\u0646\u06cc\u062f.');
  assert.match(apiErrorMessage(409, 'upload_url_expiry_unknown'), /\u062d\u0630\u0641 \u0627\u0645\u0646/);
  assert.match(apiErrorMessage(409, 'upload_intent_invalidated_by_collection_pause'), /\u0645\u06a9\u062b/);
  assert.match(apiErrorMessage(403, 'forbidden'), /اجازه انجام/);
  assert.match(apiErrorMessage(409, 'upload_url_still_valid'), /کمی بعد دوباره تلاش/);
  assert.match(apiErrorMessage(429, 'rate_limited'), /کمی بعد/);
  assert.match(apiErrorMessage(503, 'storage_provider_not_configured'), /پیکربندی یا آماده نشده/);
  assert.match(apiErrorMessage(500, 'internal_error'), /خطای داخلی/);
});

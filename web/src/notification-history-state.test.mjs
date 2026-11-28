import test from 'node:test';
import assert from 'node:assert/strict';
import { fetchNotificationHistory, getNotificationHistoryPresentation, isNotificationConsentCurrent, isNotificationCapabilityEffectivelyActive } from './notification-history-state.mjs';

test('notification capability denial becomes a privacy-disabled state but other errors propagate', async () => {
  const disabled = await fetchNotificationHistory(async () => {
    throw Object.assign(new Error('disabled'), { code: 'notification_capability_disabled' });
  }, '/owner/devices/device-id/notification-metadata');
  assert.deepEqual(disabled, { authorized: false, items: [], nextCursor: null });
  await assert.rejects(() => fetchNotificationHistory(async () => {
    throw Object.assign(new Error('forbidden'), { code: 'forbidden' });
  }, '/owner/devices/device-id/notification-metadata'), { code: 'forbidden' });
});

test('revoked notification history hides events, counts and timestamps and clears pagination', () => {
  const presentation = getNotificationHistoryPresentation({
    history: { authorized: false, items: [{ packageName: 'com.example.chat' }], nextCursor: 'stale-cursor' },
    allowlist: { eventCount: 12, lastNotificationAt: '2026-11-28T00:00:00.000Z' },
  });
  assert.equal(presentation.authorized, false);
  assert.deepEqual(presentation.items, []);
  assert.equal(presentation.nextCursor, null);
  assert.equal(presentation.eventCount, null);
  assert.equal(presentation.lastNotificationAt, null);
});

test('authorized notification history keeps bounded server summary and pagination', () => {
  const presentation = getNotificationHistoryPresentation({
    history: { authorized: true, items: [{ packageName: 'com.example.chat' }], nextCursor: 'next-page' },
    allowlist: { eventCount: 3, lastNotificationAt: '2026-11-28T00:00:00.000Z' },
  });
  assert.equal(presentation.authorized, true);
  assert.equal(presentation.items.length, 1);
  assert.equal(presentation.nextCursor, 'next-page');
  assert.equal(presentation.eventCount, 3);
  assert.equal(presentation.lastNotificationAt, '2026-11-28T00:00:00.000Z');
});

test('notification consent is current only when consent version, privacy notice and capability state are current', () => {
  const current = {
    consentEnabled: true,
    consentVersion: 'notification-metadata-v2',
    acceptedConsentVersion: 'notification-metadata-v2',
    privacyNoticeCurrent: true,
    state: 'enabled',
  };
  assert.equal(isNotificationConsentCurrent(current), true);
  assert.equal(isNotificationConsentCurrent({ ...current, privacyNoticeCurrent: false }), false);
  assert.equal(isNotificationConsentCurrent({ ...current, state: 'expired' }), false);
  assert.equal(isNotificationConsentCurrent({ ...current, acceptedConsentVersion: 'notification-metadata-v1' }), false);
  assert.equal(isNotificationConsentCurrent({ ...current, consentEnabled: false }), false);
});

test('notification capability is never presented as effective while account collection is paused', () => {
  const capability = {
    enabled: true,
    consentEnabled: true,
    consentVersion: 'notification-metadata-v2',
    acceptedConsentVersion: 'notification-metadata-v2',
    privacyNoticeCurrent: true,
    osPermissionState: 'granted',
    state: 'enabled',
  };
  assert.equal(isNotificationCapabilityEffectivelyActive(capability, false), true);
  assert.equal(isNotificationCapabilityEffectivelyActive(capability, true), false);
  assert.equal(isNotificationCapabilityEffectivelyActive(capability, undefined), false);
});

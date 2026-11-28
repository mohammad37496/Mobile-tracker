import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyNotificationAppAllowlist,
  ingestNotificationMetadataBatch,
  parseApprovedNotificationPackages,
  updateNotificationAppAllowlist,
  validateNotificationMetadataBatch,
} from './notification-metadata.mjs';

const now = Date.parse('2026-11-27T12:00:00.000Z');
const principal = { kind: 'device', status: 'active', accountId: 'account-1', deviceId: 'device-1' };
const owner = { kind: 'user', status: 'active', role: 'owner', accountId: 'account-1', userId: 'owner-1' };
const gate = {
  deviceStatus: 'active', ownerGrantEnabled: true, deviceConsentEnabled: true,
  reportedOsPermissionState: 'granted', grantVersion: 7, grantDisclosureVersion: 'owner-grant-v1', consentVersion: 'notification-metadata-v2',
  allowlistVersion: 4, allowedPackages: ['com.example.workportal'],
};
const approvedPackages = ['com.example.workportal', 'com.example.portal', 'com.example.old', 'com.example.other', 'com.whatsapp', 'org.telegram.messenger', 'com.microsoft.teams', 'com.google.android.apps.authenticator2', 'com.example.bank'];
const event = {
  eventId: '00000000-0000-4000-8000-000000000101',
  sequence: 1,
  packageName: 'com.example.workportal',
  appLabel: 'Work Portal',
  category: 'system',
  postedAt: '2026-11-27T11:59:00.000Z',
  notificationKeyHash: 'a'.repeat(64),
  status: 'active',
};

test('notification package approval is exact, reviewed, bounded by syntax and default-deny', () => {
  assert.deepEqual(parseApprovedNotificationPackages('com.example.workportal, com.whatsapp, invalid,com.example.portal'), [
    'com.example.portal', 'com.example.workportal',
  ]);
  assert.deepEqual(parseApprovedNotificationPackages(undefined), []);
  assert.deepEqual(parseApprovedNotificationPackages(Array.from({ length: 101 }, (_, index) => `com.example.app${index}`)), []);
  assert.throws(() => validateNotificationMetadataBatch({ events:[event], allowedPackages:gate.allowedPackages, gate, now }), {
    code: 'notification_private_app_forbidden',
  });
});

test('notification metadata is normalized to non-content app identity/category/time/status only', () => {
  const [normalized] = validateNotificationMetadataBatch({ events: [event], allowedPackages: gate.allowedPackages, approvedPackages, gate, now });
  assert.deepEqual(normalized, {
    eventId: event.eventId,
    sequence: 1,
    packageName: 'com.example.workportal',
    appLabel: 'Work Portal',
    category: 'system',
    postedAt: event.postedAt,
    notificationKeyHash: 'a'.repeat(64),
    status: 'active',
  });
  assert.equal(Object.hasOwn(normalized, 'title'), false);
  assert.equal(Object.hasOwn(normalized, 'text'), false);
});

test('notification ingestion requires owner grant, device consent and notification access', () => {
  for (const field of ['ownerGrantEnabled', 'deviceConsentEnabled']) {
    assert.throws(() => validateNotificationMetadataBatch({
      events: [event], allowedPackages: gate.allowedPackages, gate: { ...gate, [field]: false }, now,
    }), { code: 'notification_capability_disabled' });
  }
  assert.throws(() => validateNotificationMetadataBatch({
    events: [event], allowedPackages: gate.allowedPackages,
    gate: { ...gate, reportedOsPermissionState: 'denied' }, now,
  }), { code: 'notification_capability_disabled' });
});

test('only owner-selected package names are accepted', () => {
  assert.throws(() => validateNotificationMetadataBatch({
    events: [event], allowedPackages: ['com.example.other'], approvedPackages, gate, now,
  }), { code: 'notification_app_not_allowed' });
  assert.throws(() => validateNotificationMetadataBatch({
    events: [event], allowedPackages: [], approvedPackages, gate, now,
  }), { code: 'notification_allowlist_empty' });
});

test('notification title, body and arbitrary payload fields are rejected', () => {
  assert.throws(() => validateNotificationMetadataBatch({
    events: [{ ...event, title: 'private title' }], allowedPackages: gate.allowedPackages, approvedPackages, gate, now,
  }), { code: 'notification_content_forbidden' });
  assert.throws(() => validateNotificationMetadataBatch({
    events: [{ ...event, text: 'private message body' }], allowedPackages: gate.allowedPackages, approvedPackages, gate, now,
  }), { code: 'notification_content_forbidden' });
});

test('messaging and private notification categories and packages are excluded at the server boundary', () => {
  for (const packageName of ['com.whatsapp', 'org.telegram.messenger', 'com.microsoft.teams', 'com.google.android.apps.authenticator2', 'com.example.bank']) {
    assert.throws(() => validateNotificationMetadataBatch({
      events: [{ ...event, packageName }], allowedPackages: [packageName], approvedPackages, gate: { ...gate, allowedPackages:[packageName] }, now,
    }), { code: 'notification_private_app_forbidden' });
  }
  for (const category of ['message', 'social']) {
    assert.throws(() => validateNotificationMetadataBatch({
      events: [{ ...event, category }], allowedPackages: gate.allowedPackages, approvedPackages, gate, now,
    }), { code: 'invalid_notification_category' });
  }
});

test('notification lifecycle requires a hashed opaque key and an allowed state', () => {
  assert.throws(() => validateNotificationMetadataBatch({ events:[{...event,notificationKeyHash:'raw-notification-key'}],allowedPackages:gate.allowedPackages,approvedPackages,gate,now }), {code:'invalid_notification_key'});
  assert.throws(() => validateNotificationMetadataBatch({ events:[{...event,status:'replaced'}],allowedPackages:gate.allowedPackages,approvedPackages,gate,now }), {code:'invalid_notification_status'});
  const [removed] = validateNotificationMetadataBatch({events:[{...event,status:'removed'}],allowedPackages:gate.allowedPackages,approvedPackages,gate,now});
  assert.equal(removed.status,'removed');
});

test('malformed IDs, duplicate IDs, invalid categories and stale timestamps fail closed', () => {
  assert.throws(() => validateNotificationMetadataBatch({
    events: [{ ...event, eventId: 'not-a-uuid' }], allowedPackages: gate.allowedPackages, approvedPackages, gate, now,
  }), { code: 'invalid_notification_event_id' });
  assert.throws(() => validateNotificationMetadataBatch({
    events: [event, event], allowedPackages: gate.allowedPackages, approvedPackages, gate, now,
  }), { code: 'invalid_notification_event_id' });
  assert.throws(() => validateNotificationMetadataBatch({
    events: [{ ...event, category: 'private-message' }], allowedPackages: gate.allowedPackages, approvedPackages, gate, now,
  }), { code: 'invalid_notification_category' });
  assert.throws(() => validateNotificationMetadataBatch({
    events: [{ ...event, postedAt: '2026-01-01T00:00:00.000Z' }], allowedPackages: gate.allowedPackages, approvedPackages, gate, now,
  }), { code: 'invalid_notification_time' });
});

test('repository rechecks capability and allowlist versions atomically', async () => {
  let received;
  const repository = {
    async getNotificationGate() { return { ...gate }; },
    async ingestNotificationMetadataAtomically(input) { received = input; return { accepted: input.events.length, duplicates: 0 }; },
  };
  const result = await ingestNotificationMetadataBatch({ principal, events: [event], repository, approvedPackages, now });
  assert.deepEqual(result, { accepted: 1, duplicates: 0 });
  assert.equal(received.expectedGrantVersion, gate.grantVersion);
  assert.equal(received.expectedGrantDisclosureVersion, 'owner-grant-v1');
  assert.equal(received.expectedConsentVersion, gate.consentVersion);
  assert.equal(received.expectedAcceptedConsentVersion, 'notification-metadata-v2');
  assert.equal(received.expectedAllowlistVersion, gate.allowlistVersion);
  assert.equal(Object.hasOwn(received.events[0], 'text'), false);
});

test('notification ingestion rejects stale owner-grant and notification-consent disclosure versions before repository writes', async () => {
  let writes = 0;
  for (const staleGate of [
    { ...gate, grantDisclosureVersion: 'owner-grant-v0' },
    { ...gate, consentVersion: 'notification-metadata-v0' },
  ]) {
    const repository = {
      async getNotificationGate() { return staleGate; },
      async ingestNotificationMetadataAtomically() { writes++; return { accepted: 1, duplicates: 0 }; },
    };
    await assert.rejects(() => ingestNotificationMetadataBatch({ principal, events: [event], repository, approvedPackages, now }), {
      code: 'notification_capability_disabled',
    });
  }
  assert.equal(writes, 0);
});

test('notification ingestion requires an atomic repository adapter', async () => {
  await assert.rejects(() => ingestNotificationMetadataBatch({ principal, events: [event], repository: {}, now }), {
    code: 'atomic_notification_repository_required',
  });
});

test('only account owner can change the notification package allowlist', () => {
  const device = { accountId: 'account-1', status: 'active' };
  const result = applyNotificationAppAllowlist(owner, device, null, {
    packages: ['com.example.workportal', 'com.example.portal'], expectedVersion: 0, grantVersion: 'notification-metadata-v2',
  }, approvedPackages);
  assert.deepEqual(result.packages, ['com.example.portal', 'com.example.workportal']);
  assert.equal(result.enabled, true);
  assert.equal(result.version, 1);
  assert.throws(() => applyNotificationAppAllowlist({ ...owner, role: 'admin' }, device, null, {
    packages: ['com.example.workportal'], expectedVersion: 0, grantVersion: 'notification-metadata-v2',
  }, approvedPackages), { code: 'owner_role_required' });
  const cleared = applyNotificationAppAllowlist(owner, device, result, { packages: [], expectedVersion: 0, grantVersion: 'notification-metadata-v2' }, approvedPackages);
  assert.equal(cleared.enabled, false);
  assert.equal(cleared.version, 2);
});

test('notification allowlist rejects duplicate, malformed, stale or excessive packages', () => {
  const device = { accountId: 'account-1', status: 'active' };
  const apply = (packages) => applyNotificationAppAllowlist(owner, device, null, { packages, expectedVersion: 0, grantVersion: 'notification-metadata-v2' }, approvedPackages);
  assert.throws(() => apply(['com.example.workportal', 'com.example.workportal']), { code: 'invalid_notification_package' });
  assert.throws(() => apply(['not-a-package']), { code: 'invalid_notification_package' });
  assert.throws(() => apply(['com.whatsapp']), { code: 'notification_private_app_forbidden' });
  assert.throws(() => apply(Array.from({ length: 21 }, (_, i) => `com.example.app${i}`)), { code: 'invalid_notification_allowlist' });
  assert.throws(() => applyNotificationAppAllowlist(owner, device, null, {
    packages: ['com.example.workportal'], expectedVersion: 0, grantVersion: 'unrecognized-disclosure',
  }, approvedPackages), { code: 'unsupported_notification_disclosure' });
  assert.throws(() => applyNotificationAppAllowlist(owner, device, { version: 2 }, {
    packages: ['com.example.workportal'], expectedVersion: 0, grantVersion: 'notification-metadata-v2',
  }, approvedPackages), { code: 'stale_notification_allowlist' });
});

test('owner allowlist replacement resolves device ownership and delegates atomic version check', async () => {
  let saved;
  const repository = {
    async findOwnedDevice({ accountId, deviceId }) {
      return accountId === 'account-1' && deviceId === 'device-1' ? { accountId, status: 'active' } : null;
    },
    async getNotificationAppAllowlist() { return { version: 2, packages: ['com.example.old'] }; },
    async replaceNotificationAppAllowlistAtomically(input) { saved = input; return { status: 'updated', version: input.next.version }; },
  };
  const result = await updateNotificationAppAllowlist({
    principal: owner,
    deviceId: 'device-1',
    update: { packages: ['com.example.workportal'], expectedVersion: 2, grantVersion: 'notification-metadata-v2' },
    repository,
    approvedPackages,
  });
  assert.deepEqual(result, { status: 'updated', version: 3 });
  assert.equal(saved.expectedVersion, 2);
  assert.equal(saved.forceDisable, false);
  assert.equal(saved.next.updatedByUserId, 'owner-1');
  await updateNotificationAppAllowlist({
    principal: owner,
    deviceId: 'device-1',
    update: { packages: [], expectedVersion: 0, grantVersion: 'notification-metadata-v2' },
    repository,
    approvedPackages,
  });
  assert.equal(saved.forceDisable, true);
  await assert.rejects(() => updateNotificationAppAllowlist({
    principal: owner, deviceId: 'device-other', update: { packages: [], expectedVersion: 0, grantVersion: 'notification-metadata-v2' }, repository, approvedPackages,
  }), { code: 'device_not_found' });
});

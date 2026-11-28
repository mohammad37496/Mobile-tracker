import test from 'node:test';
import assert from 'node:assert/strict';
import { ingestInstalledAppSnapshot, validateInstalledAppSnapshot } from './installed-apps.mjs';

const now = Date.parse('2026-11-27T12:00:00.000Z');
const principal = { kind: 'device', status: 'active', accountId: 'account-1', deviceId: 'device-1' };
const gate = { deviceStatus: 'active', ownerGrantEnabled: true, deviceConsentEnabled: true, grantVersion: '2026-01', consentVersion: '2026-01' };
const snapshot = {
  snapshotId: '00000000-0000-4000-8000-000000000201',
  sequence: 1,
  capturedAt: '2026-11-27T11:55:00.000Z',
  packages: [{ packageName: 'com.example.app', label: 'Example', versionName: '2.0', versionCode: 20, systemApp: false }],
};

test('installed-app snapshot is normalized to a bounded inventory record', () => {
  const result = validateInstalledAppSnapshot({ snapshot, gate, now });
  assert.equal(result.packages.length, 1);
  assert.deepEqual(result.packages[0], {
    packageName: 'com.example.app', label: 'Example', versionName: '2.0', versionCode: 20, systemApp: false,
  });
});

test('nullable optional Android package metadata matches the API contract', () => {
  const result = validateInstalledAppSnapshot({
    snapshot: { ...snapshot, packages: [{ packageName: 'com.example.no_metadata', label: null, versionName: null, versionCode: null, systemApp: false }] },
    gate, now,
  });
  assert.deepEqual(result.packages[0], {
    packageName: 'com.example.no_metadata', label: null, versionName: null, versionCode: null, systemApp: false,
  });
});

test('installed-app inventory requires both owner grant and device consent', () => {
  for (const field of ['ownerGrantEnabled', 'deviceConsentEnabled']) {
    assert.throws(() => validateInstalledAppSnapshot({ snapshot, gate: { ...gate, [field]: false }, now }), {
      code: 'installed_apps_disabled',
    });
  }
});

test('installed-app snapshot rejects usage history and unrecognized fields', () => {
  assert.throws(() => validateInstalledAppSnapshot({
    snapshot: { ...snapshot, packages: [{ ...snapshot.packages[0], lastOpenedAt: '2026-11-27T11:00:00Z' }] }, gate, now,
  }), { code: 'invalid_installed_app_record' });
  assert.throws(() => validateInstalledAppSnapshot({
    snapshot: { ...snapshot, usageMinutes: 100 }, gate, now,
  }), { code: 'invalid_installed_app_snapshot' });
});

test('invalid, duplicate and excessive package records are rejected', () => {
  assert.throws(() => validateInstalledAppSnapshot({
    snapshot: { ...snapshot, packages: [{ ...snapshot.packages[0], packageName: 'bad package' }] }, gate, now,
  }), { code: 'invalid_installed_app_package' });
  assert.throws(() => validateInstalledAppSnapshot({
    snapshot: { ...snapshot, packages: [snapshot.packages[0], snapshot.packages[0]] }, gate, now,
  }), { code: 'invalid_installed_app_package' });
  assert.throws(() => validateInstalledAppSnapshot({
    snapshot: { ...snapshot, packages: Array.from({ length: 501 }, (_, i) => ({ packageName: `com.example.app${i}`, systemApp: false })) }, gate, now,
  }), { code: 'invalid_installed_app_snapshot' });
});

test('stale snapshots and invalid app metadata fail closed', () => {
  assert.throws(() => validateInstalledAppSnapshot({
    snapshot: { ...snapshot, capturedAt: '2026-01-01T00:00:00.000Z' }, gate, now,
  }), { code: 'invalid_snapshot_time' });
  assert.throws(() => validateInstalledAppSnapshot({
    snapshot: { ...snapshot, packages: [{ ...snapshot.packages[0], versionCode: -1 }] }, gate, now,
  }), { code: 'invalid_installed_app_record' });
});

test('repository atomically stores snapshot with the grant and consent versions', async () => {
  let received;
  const repository = {
    async getInstalledAppsGate() { return { ...gate }; },
    async saveInstalledAppSnapshotAtomically(input) { received = input; return { status: 'stored', count: input.snapshot.packages.length }; },
  };
  const result = await ingestInstalledAppSnapshot({ principal, snapshot, repository, now });
  assert.deepEqual(result, { status: 'stored', count: 1 });
  assert.equal(received.accountId, 'account-1');
  assert.equal(received.deviceId, 'device-1');
  assert.equal(received.expectedGrantVersion, gate.grantVersion);
  assert.equal(received.expectedConsentVersion, gate.consentVersion);
});

test('installed-app ingestion requires atomic persistence methods', async () => {
  await assert.rejects(() => ingestInstalledAppSnapshot({ principal, snapshot, repository: {}, now }), {
    code: 'atomic_installed_apps_repository_required',
  });
});

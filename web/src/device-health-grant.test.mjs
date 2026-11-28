import test from 'node:test';
import assert from 'node:assert/strict';
import { createDeviceHealthGrantUpdate, createOwnerCapabilityGrantUpdate, parseDeviceHealthGrant } from './device-health-grant.mjs';

test('owner grant parser selects only device health and ignores legacy capabilities', () => {
  const grant = parseDeviceHealthGrant({
    acceptedGrantVersion: 'owner-grant-v7',
    items: [
      { capability: 'location', enabled: true, version: 8 },
      { capability: 'device_health', enabled: true, consentEnabled: false, version: 3, osPermissionState: 'not_required' },
      { capability: 'user_selected_files', enabled: true, version: 4 },
    ],
  });
  assert.deepEqual(grant, {
    enabled: true, consentEnabled: false, version: 3,
    acceptedGrantVersion: 'owner-grant-v7', osPermissionState: 'not_required',
  });
});

test('owner grant update is versioned and toggles only the current device-health grant', () => {
  assert.deepEqual(createDeviceHealthGrantUpdate({
    enabled: false, version: 5, acceptedGrantVersion: 'owner-grant-v2',
  }), { enabled: true, expectedVersion: 5, grantVersion: 'owner-grant-v2' });
  assert.deepEqual(createDeviceHealthGrantUpdate({
    enabled: true, version: 6, acceptedGrantVersion: 'owner-grant-v2',
  }), { enabled: false, expectedVersion: 6, grantVersion: 'owner-grant-v2' });
});

test('owner capability updates use the accepted grant version returned by the API, including rotated versions', () => {
  assert.deepEqual(createOwnerCapabilityGrantUpdate(
    { enabled:false, version:9 },
    'owner-grant-v8',
  ), { enabled:true, expectedVersion:9, grantVersion:'owner-grant-v8' });
  assert.throws(() => createOwnerCapabilityGrantUpdate({ enabled:false, version:9 }, ''), /نسخه متن تأییدشده/);
  assert.throws(() => createOwnerCapabilityGrantUpdate({ enabled:'false', version:9 }, 'owner-grant-v8'), /نسخه متن تأییدشده/);
});

test('owner grant parser fails closed when the accepted disclosure version is missing', () => {
  assert.throws(() => parseDeviceHealthGrant({ items: [{ capability: 'device_health', enabled: false, version: 0 }] }), /نسخه متن رضایت/);
  assert.throws(() => createDeviceHealthGrantUpdate({ enabled: false, version: -1, acceptedGrantVersion: 'v1' }), /وضعیت فعلی مجوز/);
});

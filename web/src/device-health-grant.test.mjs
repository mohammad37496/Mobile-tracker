import test from 'node:test';
import assert from 'node:assert/strict';
import { createDeviceHealthGrantUpdate, createOwnerCapabilityGrantUpdate, parseDeviceHealthGrant } from './device-health-grant.mjs';

test('owner grant parser selects only device health and ignores legacy capabilities', () => {
  const grant = parseDeviceHealthGrant({
    acceptedGrantVersion: 'owner-grant-v7',
    items: [
      { capability: 'location', enabled: true, version: 8 },
      { capability: 'device_health', enabled: true, consentEnabled: false, version: 3, osPermissionState: 'not_required', consentVersion: 'device-consent-v1', acceptedConsentVersion: 'device-consent-v1', privacyNoticeCurrent: true, state: 'disabled' },
      { capability: 'user_selected_files', enabled: true, version: 4 },
    ],
  });
  assert.deepEqual(grant, {
    enabled: true, consentEnabled: false, version: 3,
    acceptedGrantVersion: 'owner-grant-v7', osPermissionState: 'not_required',
    consentVersion: 'device-consent-v1', acceptedConsentVersion: 'device-consent-v1',
    privacyNoticeCurrent: true, state: 'disabled',
  });
});

test('health consent parser preserves the independent device-consent and privacy-notice gates', () => {
  const grant = parseDeviceHealthGrant({
    acceptedGrantVersion: 'owner-grant-v1',
    items: [{ capability:'device_health', enabled:true, version:4, consentEnabled:true,
      consentVersion:'device-consent-v1', acceptedConsentVersion:'device-consent-v1',
      privacyNoticeCurrent:true, state:'enabled', osPermissionState:'not_required' }],
  });
  assert.equal(grant.consentVersion, 'device-consent-v1');
  assert.equal(grant.acceptedConsentVersion, 'device-consent-v1');
  assert.equal(grant.privacyNoticeCurrent, true);
  assert.equal(grant.state, 'enabled');
  const stale = parseDeviceHealthGrant({
    acceptedGrantVersion:'owner-grant-v1',
    items:[{ capability:'device_health', enabled:true, version:4, consentEnabled:true,
      consentVersion:'device-consent-v1', acceptedConsentVersion:'device-consent-v2',
      privacyNoticeCurrent:false, state:'expired' }],
  });
  assert.equal(stale.privacyNoticeCurrent, false);
  assert.equal(stale.state, 'expired');
});

test('owner grant update is versioned and toggles only the current device-health grant', () => {
  assert.deepEqual(createDeviceHealthGrantUpdate({
    enabled: false, version: 5, acceptedGrantVersion: 'owner-grant-v2',
  }), { enabled: true, expectedVersion: 5, grantVersion: 'owner-grant-v2' });
  assert.deepEqual(createDeviceHealthGrantUpdate({
    enabled: true, version: 6, acceptedGrantVersion: 'owner-grant-v2',
  }), { enabled: false, expectedVersion: 6, grantVersion: 'owner-grant-v2' });
});

test('a stale owner grant version is treated as disabled so the owner can regrant', () => {
  const grant = parseDeviceHealthGrant({
    acceptedGrantVersion: 'owner-grant-v2',
    items: [{ capability: 'device_health', enabled: false, version: 4, grantVersion: 'owner-grant-v1', consentEnabled: true, osPermissionState: 'not_required' }],
  });
  assert.equal(grant.enabled, false);
  assert.equal(createDeviceHealthGrantUpdate(grant).enabled, true);
  assert.equal(createDeviceHealthGrantUpdate(grant).grantVersion, 'owner-grant-v2');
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

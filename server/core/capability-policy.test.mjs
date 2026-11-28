import test from 'node:test';
import assert from 'node:assert/strict';
import {
  applyCapabilityUpdate,
  applyOwnerCapabilityGrant,
  canAccessDeviceResource,
  canIngestCapabilityData,
  canManageDeviceCapabilities,
  canReadOwnerDevice,
  PolicyError,
} from './capability-policy.mjs';

const acceptedConsentVersions = {
  device_health: ['2026-01'],
  installed_app_inventory: ['2026-01'],
  location: ['2026-01'],
  selected_notification_metadata: ['2026-01'],
  user_selected_files: ['2026-01'],
};

test('all known capabilities can be disabled without permission, grant or current consent', () => {
  for (const capability of Object.keys(acceptedConsentVersions)) {
    const result = applyCapabilityUpdate(null, {
      capability, enabled: false, consentVersion: 'older-version',
    }, { acceptedConsentVersions: {} });
    assert.equal(result.enabled, false);
    assert.equal(result.state, 'disabled');
    assert.equal(result.version, 1);
  }
});

test('location cannot be enabled without the reported Android permission', () => {
  assert.throws(() => applyCapabilityUpdate(null, {
    capability: 'location', enabled: true, expectedVersion: 0,
    consentVersion: '2026-01', osPermissionState: 'denied',
  }, { acceptedConsentVersions, serverGrantEnabled: true }), { code: 'os_permission_missing' });
});

test('notification metadata requires reported notification access', () => {
  assert.throws(() => applyCapabilityUpdate(null, {
    capability: 'selected_notification_metadata', enabled: true, expectedVersion: 0,
    consentVersion: '2026-01', osPermissionState: 'unknown',
  }, { acceptedConsentVersions, serverGrantEnabled: true }), { code: 'os_permission_missing' });
});

test('unsupported or outdated consent fails closed', () => {
  assert.throws(() => applyCapabilityUpdate(null, {
    capability: 'location', enabled: true, expectedVersion: 0,
    consentVersion: '2025-01', osPermissionState: 'granted',
  }, { acceptedConsentVersions, serverGrantEnabled: true }), { code: 'consent_version_not_accepted' });
  assert.throws(() => applyCapabilityUpdate(null, {
    capability: 'microphone_recording', enabled: true, expectedVersion: 0,
    consentVersion: '2026-01', osPermissionState: 'granted',
  }, { acceptedConsentVersions, serverGrantEnabled: true }), { code: 'unknown_capability' });
});

test('device consent cannot enable a capability without an owner-side server grant', () => {
  assert.throws(() => applyCapabilityUpdate(null, {
    capability: 'device_health', enabled: true, expectedVersion: 0,
    consentVersion: '2026-01', osPermissionState: 'not_required',
  }, { acceptedConsentVersions }), { code: 'owner_grant_missing' });
});

test('a permitted capability requires owner grant, accepted consent and current version', () => {
  const result = applyCapabilityUpdate(null, {
    capability: 'location', enabled: true, expectedVersion: 0,
    consentVersion: '2026-01', osPermissionState: 'granted',
  }, { acceptedConsentVersions, serverGrantEnabled: true });
  assert.equal(result.enabled, true);
  assert.equal(result.state, 'enabled');
  assert.equal(result.version, 1);
});

test('stale capability update is rejected to prevent overwriting a newer state', () => {
  assert.throws(() => applyCapabilityUpdate({ version: 4, enabled: false }, {
    capability: 'device_health', enabled: true, expectedVersion: 3,
    consentVersion: '2026-01', osPermissionState: 'not_required',
  }, { acceptedConsentVersions, serverGrantEnabled: true }), { code: 'stale_capability_state' });
});

test('device resource authorization requires exact active account and device ownership', () => {
  const principal = { kind: 'device', status: 'active', accountId: 'a1', deviceId: 'd1' };
  assert.equal(canAccessDeviceResource(principal, { status: 'active', accountId: 'a1', deviceId: 'd1' }), true);
  assert.equal(canAccessDeviceResource(principal, { status: 'active', accountId: 'a2', deviceId: 'd1' }), false);
  assert.equal(canAccessDeviceResource(principal, { status: 'active', accountId: 'a1', deviceId: 'd2' }), false);
  assert.equal(canAccessDeviceResource({ ...principal, status: 'revoked' }, { status: 'active', accountId: 'a1', deviceId: 'd1' }), false);
  assert.equal(canAccessDeviceResource(principal, { status: 'deleted', accountId: 'a1', deviceId: 'd1' }), false);
  assert.equal(canAccessDeviceResource(null, { status: 'active', accountId: 'a1', deviceId: 'd1' }), false);
});

test('owner dashboard roles are account-scoped and only owner can grant capabilities', () => {
  const device = { accountId: 'account-a', status: 'active' };
  const owner = { kind: 'user', status: 'active', role: 'owner', accountId: 'account-a' };
  const admin = { ...owner, role: 'admin' };
  const reader = { ...owner, role: 'reader' };
  assert.equal(canReadOwnerDevice(owner, device), true);
  assert.equal(canReadOwnerDevice(admin, device), true);
  assert.equal(canReadOwnerDevice(reader, device), true);
  assert.equal(canManageDeviceCapabilities(owner, device), true);
  assert.equal(canManageDeviceCapabilities(admin, device), false);
  assert.equal(canManageDeviceCapabilities(reader, device), false);
  assert.equal(canReadOwnerDevice({ ...owner, accountId: 'account-b' }, device), false);
});

test('owner grant is a separate, versioned gate and can be revoked immediately', () => {
  const device = { accountId: 'account-a', status: 'active' };
  const owner = { kind: 'user', status: 'active', role: 'owner', accountId: 'account-a', userId: 'user-a' };
  const acceptedGrantVersions = { location: ['2026-01'] };
  const grant = applyOwnerCapabilityGrant(owner, device, null, {
    capability: 'location', enabled: true, expectedVersion: 0, grantVersion: '2026-01',
  }, { acceptedGrantVersions });
  assert.equal(grant.enabled, true);
  assert.equal(grant.version, 1);
  assert.equal(grant.grantedByUserId, 'user-a');
  assert.throws(() => applyOwnerCapabilityGrant({ ...owner, role: 'admin' }, device, null, {
    capability: 'location', enabled: true, expectedVersion: 0, grantVersion: '2026-01',
  }, { acceptedGrantVersions }), { code: 'owner_role_required' });
  const revoked = applyOwnerCapabilityGrant(owner, device, grant, {
    capability: 'location', enabled: false, grantVersion: 'old-version',
  }, { acceptedGrantVersions: {} });
  assert.equal(revoked.enabled, false);
  assert.equal(revoked.version, 2);
});

test('sensitive data ingestion requires active device, owner grant and device consent', () => {
  const base = {
    capability: 'location', deviceStatus: 'active', ownerGrantEnabled: true,
    deviceConsentEnabled: true, reportedOsPermissionState: 'granted',
  };
  assert.equal(canIngestCapabilityData(base), true);
  assert.equal(canIngestCapabilityData({ ...base, accountPaused: true }), false);
  assert.equal(canIngestCapabilityData({ ...base, ownerGrantEnabled: false }), false);
  assert.equal(canIngestCapabilityData({ ...base, deviceConsentEnabled: false }), false);
  assert.equal(canIngestCapabilityData({ ...base, reportedOsPermissionState: 'unknown' }), false);
  assert.equal(canIngestCapabilityData({ ...base, deviceStatus: 'revoked' }), false);
  assert.equal(canIngestCapabilityData({ ...base, capability: 'microphone_recording' }), false);
  assert.equal(canIngestCapabilityData({ ...base, capability: 'device_health', reportedOsPermissionState: 'not_required' }), true);
});

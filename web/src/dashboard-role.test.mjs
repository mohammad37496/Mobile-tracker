import test from 'node:test';
import assert from 'node:assert/strict';
import { getDashboardPermissions } from './dashboard-state.mjs';

test('owner can use owner-only dashboard actions', () => {
  const permissions = getDashboardPermissions('owner');
  assert.equal(permissions.canReadCapabilities, true);
  assert.equal(permissions.canReadBatteryHistory, true);
  assert.equal(permissions.canManageDevices, true);
  assert.equal(permissions.canManageNotifications, true);
  assert.equal(permissions.canControlGlobalPause, true);
  assert.equal(permissions.canManageOrganizationMembers, true);
});

test('admin and reader retain read-only dashboard, battery and security-event access', () => {
  for (const role of ['admin', 'reader']) {
    const permissions = getDashboardPermissions(role);
    assert.equal(permissions.canReadDashboard, true);
    assert.equal(permissions.canReadCapabilities, true);
    assert.equal(permissions.canReadBatteryHistory, true);
    assert.equal(permissions.canReadSecurityEvents, true);
    assert.equal(permissions.canManageDevices, false);
    assert.equal(permissions.canManageNotifications, false);
    assert.equal(permissions.canControlGlobalPause, false);
    assert.equal(permissions.canManageOrganizationMembers, false);
  }
});

test('unknown roles fail closed', () => {
  const permissions = getDashboardPermissions('unknown');
  assert.equal(permissions.canReadDashboard, false);
  assert.equal(permissions.canManageDevices, false);
  assert.equal(permissions.canControlGlobalPause, false);
  assert.equal(permissions.canManageOrganizationMembers, false);
});

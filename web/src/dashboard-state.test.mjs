import test from 'node:test';
import assert from 'node:assert/strict';
import { filterDevices, getDashboardSummary, revokeDevice } from './dashboard-state.mjs';

const devices = [
  { id: 'a', name: 'Phone', assetCode:'MT-001', model: 'Pixel', status: 'active', minutesSinceSeen: 3, capabilities: [{ enabled: true }] },
  { id: 'b', name: 'Tablet', model: 'Galaxy', status: 'active', minutesSinceSeen: 40, capabilities: [] },
  { id: 'c', name: 'Old phone', model: 'Xiaomi', status: 'revoked', minutesSinceSeen: 1, capabilities: [{ enabled: false }] },
];

test('device search matches name and model case-insensitively', () => {
  assert.deepEqual(filterDevices(devices, 'PIX'), [devices[0]]);
  assert.deepEqual(filterDevices(devices, 'phone').map((item) => item.id), ['a', 'c']);
  assert.equal(filterDevices(devices, 'missing').length, 0);
  assert.deepEqual(filterDevices(devices, 'mt-001'), [devices[0]]);
});

test('device status filter composes with search and supports all, active and revoked', () => {
  assert.deepEqual(filterDevices(devices, '', 'active').map((item) => item.id), ['a', 'b']);
  assert.deepEqual(filterDevices(devices, '', 'revoked').map((item) => item.id), ['c']);
  assert.deepEqual(filterDevices(devices, 'pixel', 'active').map((item) => item.id), ['a']);
});

test('dashboard summary counts active, revoked and recently seen active devices', () => {
  assert.deepEqual(getDashboardSummary(devices), { total: 3, active: 2, revoked: 1, recent: 1 });
});

test('revocation disables capabilities and leaves the input list unchanged', () => {
  const result = revokeDevice(devices, 'a');
  assert.equal(result[0].status, 'revoked');
  assert.equal(result[0].capabilities[0].enabled, false);
  assert.equal(devices[0].status, 'active');
  assert.equal(revokeDevice(devices, 'unknown')[0].status, 'active');
});

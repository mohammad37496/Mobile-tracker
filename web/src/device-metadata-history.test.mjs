import test from 'node:test';
import assert from 'node:assert/strict';
import { extractDeviceMetadataChanges } from './device-metadata-history.mjs';

test('metadata history records the first known snapshot and only subsequent changes', () => {
  const changes = extractDeviceMetadataChanges([
    { observedAt: '2026-11-01T10:00:00.000Z', manufacturer: 'Google', model: 'Pixel 9', androidVersion: '16', androidSdk: 36, appVersion: '1.0.0' },
    { observedAt: '2026-11-01T10:15:00.000Z', manufacturer: 'Google', model: 'Pixel 9', androidVersion: '16', androidSdk: 36, appVersion: '1.0.0' },
    { observedAt: '2026-11-03T08:00:00.000Z', manufacturer: 'Google', model: 'Pixel 9', androidVersion: '17', androidSdk: 37, appVersion: '1.1.0' },
  ]);
  assert.equal(changes.length, 2);
  assert.equal(changes[0].initial, true);
  assert.deepEqual(changes[0].changedFields, ['manufacturer', 'model', 'androidVersion', 'androidSdk', 'appVersion']);
  assert.equal(changes[1].initial, false);
  assert.deepEqual(changes[1].changedFields, ['androidVersion', 'androidSdk', 'appVersion']);
  assert.equal(changes[1].metadata.model, 'Pixel 9');
});

test('metadata history ignores legacy snapshots without metadata and merges sparse later values', () => {
  const changes = extractDeviceMetadataChanges([
    { observedAt: '2026-10-30T00:00:00.000Z', batteryPercent: 70 },
    { observedAt: '2026-10-31T00:00:00.000Z', manufacturer: 'Samsung', model: 'S26' },
    { observedAt: '2026-11-01T00:00:00.000Z', manufacturer: 'Samsung', model: 'S26', appVersion: '2.0.0' },
  ]);
  assert.equal(changes.length, 2);
  assert.deepEqual(changes[0].changedFields, ['manufacturer', 'model']);
  assert.equal(changes[1].metadata.androidVersion, undefined);
  assert.equal(changes[1].metadata.appVersion, '2.0.0');
});

test('metadata history rejects invalid input', () => {
  assert.throws(() => extractDeviceMetadataChanges(null), /تاریخچه مشخصات/);
});

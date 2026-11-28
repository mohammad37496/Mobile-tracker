import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeDeviceAssetCode } from './device-asset-code.mjs';

test('normalizes bounded organization asset codes to uppercase', () => {
  assert.equal(normalizeDeviceAssetCode(' mt-001 '), 'MT-001');
  assert.equal(normalizeDeviceAssetCode('A_2'), 'A_2');
  assert.equal(normalizeDeviceAssetCode('9DEVICE'), '9DEVICE');
});

test('rejects ambiguous, personal or unbounded asset labels', () => {
  for (const value of [null, 1, '', 'A', 'has space', 'MT/001', 'Ä-001', '-MT001', 'X'.repeat(33)]) {
    assert.equal(normalizeDeviceAssetCode(value), null, String(value));
  }
});

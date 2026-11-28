import test from 'node:test';
import assert from 'node:assert/strict';
import { isProductCapability, PRODUCT_CAPABILITIES } from './product-scope.mjs';

test('Mobile Tracker exposes device health and selected notification metadata only', () => {
  assert.deepEqual([...PRODUCT_CAPABILITIES], ['device_health', 'selected_notification_metadata']);
  assert.equal(isProductCapability('device_health'), true);
  assert.equal(isProductCapability('selected_notification_metadata'), true);
  for (const capability of ['location', 'installed_app_inventory', 'user_selected_files', 'unknown']) {
    assert.equal(isProductCapability(capability), false, `${capability} must remain outside the product scope`);
  }
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { bindAssetCodeForm } from './asset-code-form.mjs';

test('non-owner device detail safely skips the absent asset-code form', () => {
  assert.equal(bindAssetCodeForm(null, () => {}), false);
});

test('owner device detail binds the asset-code submit handler once', () => {
  let binding;
  const form = { addEventListener(type, handler) { binding = { type, handler }; } };
  const handler = () => {};
  assert.equal(bindAssetCodeForm(form, handler), true);
  assert.deepEqual(binding, { type: 'submit', handler });
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { createFileUploadIntent, completeFileUpload } from './upload-intents.mjs';

const principal = { kind: 'device', status: 'active', accountId: 'account-1', deviceId: 'device-1' };
const request = {
  displayName: 'selected-photo.jpg',
  mimeType: 'image/jpeg',
  sizeBytes: 1024,
  sha256: 'a'.repeat(64),
  selectionSource: 'android_photo_picker',
};
const origins = ['https://uploads.example.test'];

class MemoryUploadRepository {
  constructor() {
    this.gate = {
      deviceStatus: 'active', ownerGrantEnabled: true, deviceConsentEnabled: true,
      capabilityGrantId: 'grant-1', grantVersion: '2026-01', consentVersion: '2026-01',
    };
    this.intents = new Map();
    this.files = new Map();
  }

  async getCapabilityGate({ accountId, deviceId, capability }) {
    if (accountId !== 'account-1' || deviceId !== 'device-1' || capability !== 'user_selected_files') return null;
    return { ...this.gate };
  }

  async createUploadIntentAtomically(intent) {
    if (this.gate.deviceStatus !== 'active' || !this.gate.ownerGrantEnabled || !this.gate.deviceConsentEnabled ||
        intent.expectedGrantVersion !== this.gate.grantVersion || intent.expectedConsentVersion !== this.gate.consentVersion) {
      throw new Error('capability revoked during intent creation');
    }
    this.intents.set(intent.id, { ...intent, consumedAt: null });
  }

  async findUploadIntentForDevice({ fileId, accountId, deviceId }) {
    const intent = this.intents.get(fileId);
    if (!intent || intent.accountId !== accountId || intent.deviceId !== deviceId) return null;
    return { ...intent, ...this.gate };
  }

  async completeUploadIntentAtomically(input) {
    const intent = this.intents.get(input.fileId);
    if (!intent || intent.accountId !== input.accountId || intent.deviceId !== input.deviceId) return { status: 'not_found' };
    if (intent.consumedAt) return { status: 'already_consumed' };
    if (this.gate.deviceStatus !== 'active' || !this.gate.ownerGrantEnabled || !this.gate.deviceConsentEnabled ||
        input.capabilityGrantId !== this.gate.capabilityGrantId ||
        input.expectedGrantVersion !== this.gate.grantVersion || input.expectedConsentVersion !== this.gate.consentVersion) {
      return { status: 'revoked' };
    }
    intent.consumedAt = input.completedAt;
    this.files.set(input.fileId, { ...input });
    return { status: 'completed', fileId: input.fileId };
  }
}

class MemoryUploadStorage {
  constructor() {
    this.objects = new Map();
    this.quarantined = [];
    this.onHead = null;
  }

  async createSignedUpload(input) {
    this.signed = input;
    return {
      url: `https://uploads.example.test/${encodeURIComponent(input.objectKey)}?signature=temporary`,
      method: input.method,
      expiresAt: input.expiresAt,
      requiredHeaders: { 'Content-Type': input.contentType, 'x-content-sha256': input.sha256 },
    };
  }

  async inspectObject({ objectKey }) {
    if (this.onHead) await this.onHead();
    return this.objects.get(objectKey) ?? null;
  }

  async quarantineObject(item) { this.quarantined.push(item); }
}

async function createFixture() {
  const repository = new MemoryUploadRepository();
  const storage = new MemoryUploadStorage();
  const intent = await createFileUploadIntent({
    principal, request, repository, storage, allowedUploadOrigins: origins, now: 1000,
  });
  storage.objects.set(repository.intents.get(intent.fileId).objectKey, {
    objectVersionId: 'version-1',
    sizeBytes: request.sizeBytes, mimeType: request.mimeType, sha256: request.sha256,
    scanStatus: 'clean', scannerVersion: 'test-scanner-1', scannedAt: new Date(1500).toISOString(),
  });
  return { repository, storage, intent };
}

test('upload intent is bound to active owner grant, device consent, metadata and allowlisted HTTPS origin', async () => {
  const { repository, storage, intent } = await createFixture();
  const stored = repository.intents.get(intent.fileId);
  assert.equal(intent.uploadMethod, 'PUT');
  assert.equal(new URL(intent.uploadUrl).origin, origins[0]);
  assert.equal(stored.accountId, principal.accountId);
  assert.equal(stored.deviceId, principal.deviceId);
  assert.equal(stored.expectedSha256, request.sha256);
  assert.equal(stored.objectKey.startsWith('device-files/'), true);
  assert.equal(Object.hasOwn(request, 'objectKey'), false);
  assert.equal(storage.signed.sha256, request.sha256);
});

test('intent creation fails without both independent grants', async () => {
  for (const field of ['ownerGrantEnabled', 'deviceConsentEnabled']) {
    const repository = new MemoryUploadRepository();
    const storage = new MemoryUploadStorage();
    repository.gate[field] = false;
    await assert.rejects(() => createFileUploadIntent({
      principal, request, repository, storage, allowedUploadOrigins: origins, now: 1000,
    }), { code: 'file_capability_disabled' });
  }
});

test('intent creation enforces the configured storage byte limit before issuing a signed URL', async () => {
  const repository = new MemoryUploadRepository();
  const storage = new MemoryUploadStorage();
  await assert.rejects(() => createFileUploadIntent({
    principal, request: { ...request, sizeBytes: 1024 }, repository, storage,
    allowedUploadOrigins: origins, maxFileBytes: 512, now: 1000,
  }), { code: 'file_size_not_allowed' });
  assert.equal(storage.signed, undefined);
  assert.equal(repository.intents.size, 0);
});

test('client cannot select arbitrary storage origin or unsafe file metadata', async () => {
  const repository = new MemoryUploadRepository();
  const storage = new MemoryUploadStorage();
  storage.createSignedUpload = async () => ({ url: 'http://127.0.0.1/private', method: 'PUT', requiredHeaders: {} });
  await assert.rejects(() => createFileUploadIntent({
    principal, request, repository, storage, allowedUploadOrigins: origins, now: 1000,
  }), { code: 'upload_origin_not_allowed' });
  await assert.rejects(() => createFileUploadIntent({
    principal, request: { ...request, displayName: '../secrets.txt' }, repository,
    storage: new MemoryUploadStorage(), allowedUploadOrigins: origins, now: 1000,
  }), { code: 'invalid_file_name' });
  await assert.rejects(() => createFileUploadIntent({
    principal, request: { ...request, mimeType: 'application/x-executable' }, repository,
    storage: new MemoryUploadStorage(), allowedUploadOrigins: origins, now: 1000,
  }), { code: 'file_type_not_allowed' });
});

test('completion verifies storage object metadata and consumes intent exactly once', async () => {
  const { repository, storage, intent } = await createFixture();
  const result = await completeFileUpload({ principal, fileId: intent.fileId, repository, storage, now: 2000 });
  assert.deepEqual(result, { status: 'completed', fileId: intent.fileId });
  assert.equal(repository.files.size, 1);
  assert.equal(repository.files.get(intent.fileId).verifiedObjectVersionId, 'version-1');
  await assert.rejects(() => completeFileUpload({ principal, fileId: intent.fileId, repository, storage, now: 3000 }), { code: 'upload_intent_consumed' });
});

test('completion rechecks intent expiry after storage inspection before registration', async () => {
  const { repository, storage, intent } = await createFixture();
  const expiresAt = Date.parse(repository.intents.get(intent.fileId).expiresAt);
  await assert.rejects(() => completeFileUpload({
    principal, fileId: intent.fileId, repository, storage, now: 2000,
    clock: () => expiresAt + 1,
  }), { code: 'upload_intent_expired' });
  assert.equal(repository.files.size, 0);
});

test('completion rejects an upload intent from before a pause transition before inspecting storage', async () => {
  const { repository, storage, intent } = await createFixture();
  const lookup = repository.findUploadIntentForDevice.bind(repository);
  repository.findUploadIntentForDevice = async (input) => ({ ...await lookup(input), pauseVersionChanged: true });
  storage.onHead = async () => { throw new Error('must not inspect an invalidated upload'); };
  await assert.rejects(() => completeFileUpload({ principal, fileId: intent.fileId, repository, storage, now: 2000 }), {
    code: 'upload_intent_invalidated_by_collection_pause',
  });
  assert.equal(repository.files.size, 0);
  assert.equal(storage.quarantined.length, 0);
});

test('completion rejects storage adapters that do not identify the immutable inspected object version', async () => {
  const { repository, storage, intent } = await createFixture();
  const objectKey = repository.intents.get(intent.fileId).objectKey;
  storage.objects.set(objectKey, {
    sizeBytes: request.sizeBytes, mimeType: request.mimeType, sha256: request.sha256,
    scanStatus: 'clean', scannerVersion: 'test-scanner-1', scannedAt: new Date(1500).toISOString(),
  });
  await assert.rejects(() => completeFileUpload({ principal, fileId: intent.fileId, repository, storage, now: 2000 }), { code: 'upload_object_mismatch' });
  assert.equal(repository.files.size, 0);
  assert.equal(storage.quarantined.length, 1);
});

test('mismatched object is quarantined and never registered', async () => {
  const { repository, storage, intent } = await createFixture();
  const objectKey = repository.intents.get(intent.fileId).objectKey;
  storage.objects.set(objectKey, {
    objectVersionId: 'version-2',
    sizeBytes: 999, mimeType: 'image/png', sha256: 'b'.repeat(64),
    scanStatus: 'clean', scannerVersion: 'test-scanner-1', scannedAt: new Date(1500).toISOString(),
  });
  await assert.rejects(() => completeFileUpload({ principal, fileId: intent.fileId, repository, storage, now: 2000 }), { code: 'upload_object_mismatch' });
  assert.equal(repository.files.size, 0);
  assert.equal(storage.quarantined.length, 1);
});

test('revocation between object inspection and finalization prevents registration', async () => {
  const { repository, storage, intent } = await createFixture();
  storage.onHead = async () => { repository.gate.deviceConsentEnabled = false; };
  await assert.rejects(() => completeFileUpload({ principal, fileId: intent.fileId, repository, storage, now: 2000 }), { code: 'upload_completion_rejected' });
  assert.equal(repository.files.size, 0);
});

test('object is not registered until the malware scanner reports clean', async () => {
  const { repository, storage, intent } = await createFixture();
  const objectKey = repository.intents.get(intent.fileId).objectKey;
  storage.objects.set(objectKey, {
    objectVersionId: 'version-3',
    sizeBytes: request.sizeBytes, mimeType: request.mimeType, sha256: request.sha256,
    scanStatus: 'pending', scannerVersion: 'test-scanner-1', scannedAt: new Date(1500).toISOString(),
  });
  await assert.rejects(() => completeFileUpload({ principal, fileId: intent.fileId, repository, storage, now: 2000 }), { code: 'upload_object_mismatch' });
  assert.equal(repository.files.size, 0);
  assert.equal(storage.quarantined.length, 1);
});

test('upload intent lookup is scoped to exact account and device', async () => {
  const { repository, storage, intent } = await createFixture();
  await assert.rejects(() => completeFileUpload({
    principal: { ...principal, deviceId: 'device-other' }, fileId: intent.fileId, repository, storage, now: 2000,
  }), { code: 'upload_intent_not_found' });
});

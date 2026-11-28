import { randomUUID, timingSafeEqual } from 'node:crypto';
import { canIngestCapabilityData, PolicyError } from './capability-policy.mjs';

const MAX_FILE_SIZE = 50 * 1024 * 1024;
const DEFAULT_INTENT_TTL_MS = 10 * 60 * 1000;
const DEFAULT_MIME_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/webp', 'application/pdf', 'text/plain',
]);

function constantTimeHexEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || !/^[a-f0-9]{64}$/i.test(left) || !/^[a-f0-9]{64}$/i.test(right)) return false;
  return timingSafeEqual(Buffer.from(left.toLowerCase(), 'hex'), Buffer.from(right.toLowerCase(), 'hex'));
}

function validatePrincipal(principal) {
  if (!principal || principal.kind !== 'device' || principal.status !== 'active' || !principal.accountId || !principal.deviceId) {
    throw new PolicyError('device_auth_required', 'An active authenticated device is required.');
  }
}

function validateFileRequest(request, allowedMimeTypes, maxFileBytes = MAX_FILE_SIZE) {
  if (!request || typeof request.displayName !== 'string' || !request.displayName.trim() || request.displayName.length > 120 ||
      /[\\/\u0000-\u001f]/.test(request.displayName)) {
    throw new PolicyError('invalid_file_name', 'File display name is invalid.');
  }
  if (typeof request.mimeType !== 'string' || !allowedMimeTypes.has(request.mimeType.toLowerCase())) {
    throw new PolicyError('file_type_not_allowed', 'File type is not allowed.');
  }
  if (!Number.isSafeInteger(request.sizeBytes) || request.sizeBytes < 1 || request.sizeBytes > Math.min(MAX_FILE_SIZE, maxFileBytes)) {
    throw new PolicyError('file_size_not_allowed', 'File size is outside the allowed range.');
  }
  if (typeof request.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(request.sha256)) {
    throw new PolicyError('invalid_file_digest', 'A SHA-256 digest is required.');
  }
  if (!['android_photo_picker', 'android_document_picker'].includes(request.selectionSource)) {
    throw new PolicyError('invalid_selection_source', 'File must come from a supported Android system picker.');
  }
  return Object.freeze({
    displayName: request.displayName.trim(),
    mimeType: request.mimeType.toLowerCase(),
    sizeBytes: request.sizeBytes,
    sha256: request.sha256.toLowerCase(),
    selectionSource: request.selectionSource,
  });
}

function requireMethod(target, method, code) {
  if (!target || typeof target[method] !== 'function') throw new PolicyError(code, `Required adapter method ${method} is unavailable.`);
}

export async function createFileUploadIntent({
  principal,
  request,
  repository,
  storage,
  allowedUploadOrigins,
  allowedMimeTypes = DEFAULT_MIME_TYPES,
  maxFileBytes = MAX_FILE_SIZE,
  now = Date.now(),
  ttlMs = DEFAULT_INTENT_TTL_MS,
}) {
  validatePrincipal(principal);
  requireMethod(repository, 'getCapabilityGate', 'upload_repository_required');
  const gate = await repository.getCapabilityGate({
    accountId: principal.accountId,
    deviceId: principal.deviceId,
    capability: 'user_selected_files',
  });
  if(gate?.accountPaused===true)throw new PolicyError('account_collection_paused','Account-wide collection is paused.');
  if (!canIngestCapabilityData({
    capability: 'user_selected_files',
    deviceStatus: gate?.deviceStatus,
    ownerGrantEnabled: gate?.ownerGrantEnabled,
    deviceConsentEnabled: gate?.deviceConsentEnabled,
  })) throw new PolicyError('file_capability_disabled', 'Owner grant and device consent are both required.');
  requireMethod(repository, 'createUploadIntentAtomically', 'upload_repository_required');
  requireMethod(storage, 'createSignedUpload', 'upload_storage_required');
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(ttlMs) || ttlMs < 60000 || ttlMs > DEFAULT_INTENT_TTL_MS) {
    throw new PolicyError('invalid_upload_intent_ttl', 'Upload intent lifetime is invalid.');
  }
  if (!Array.isArray(allowedUploadOrigins) || allowedUploadOrigins.length === 0) {
    throw new PolicyError('upload_origin_allowlist_required', 'Configured upload origins are required.');
  }
  if (!(allowedMimeTypes instanceof Set) && !Array.isArray(allowedMimeTypes)) {
    throw new PolicyError('invalid_mime_allowlist', 'A configured MIME allowlist is required.');
  }
  const mimeAllowlist = allowedMimeTypes instanceof Set ? allowedMimeTypes : new Set(allowedMimeTypes);
  const file = validateFileRequest(request, mimeAllowlist, maxFileBytes);
  if (!gate.capabilityGrantId || !gate.grantVersion || !gate.consentVersion) {
    throw new PolicyError('file_capability_gate_incomplete', 'The active capability grant and consent receipt are incomplete.');
  }
  const fileId = randomUUID();
  const objectKey = `device-files/${randomUUID()}`;
  const expiresAt = new Date(now + ttlMs).toISOString();
  const signed = await storage.createSignedUpload({
    objectKey,
    method: 'PUT',
    contentType: file.mimeType,
    sizeBytes: file.sizeBytes,
    sha256: file.sha256,
    expiresAt,
  });
  let uploadUrl;
  try { uploadUrl = new URL(signed?.url); } catch { throw new PolicyError('invalid_signed_upload_url', 'Storage adapter returned an invalid URL.'); }
  if (uploadUrl.protocol !== 'https:' || uploadUrl.username || uploadUrl.password || uploadUrl.hash || !allowedUploadOrigins.includes(uploadUrl.origin)) {
    throw new PolicyError('upload_origin_not_allowed', 'Storage URL origin is not allowlisted.');
  }
  if (signed.method !== 'PUT' || !signed.requiredHeaders || typeof signed.requiredHeaders !== 'object' || Array.isArray(signed.requiredHeaders) ||
      !Number.isFinite(Date.parse(signed.expiresAt)) || Date.parse(signed.expiresAt) <= now || Date.parse(signed.expiresAt) > Date.parse(expiresAt) ||
      Object.entries(signed.requiredHeaders).some(([key, value]) => !/^[A-Za-z0-9-]{1,80}$/.test(key) || typeof value !== 'string' || /[\r\n]/.test(value))) {
    throw new PolicyError('invalid_signed_upload', 'Storage adapter returned an invalid upload policy.');
  }

  const intent = {
    id: fileId,
    accountId: principal.accountId,
    deviceId: principal.deviceId,
    capabilityGrantId: gate.capabilityGrantId,
    expectedGrantVersion: gate.grantVersion,
    expectedConsentVersion: gate.consentVersion,
    objectKey,
    method: 'PUT',
    expectedSizeBytes: file.sizeBytes,
    expectedMimeType: file.mimeType,
    expectedSha256: file.sha256,
    displayName: file.displayName,
    selectionSource: file.selectionSource,
    expiresAt,
    createdAt: new Date(now).toISOString(),
  };
  // The repository must re-check both grant versions in the same transaction
  // that inserts the intent, closing a revoke-vs-create race.
  await repository.createUploadIntentAtomically(intent);
  return Object.freeze({
    fileId,
    uploadUrl: uploadUrl.toString(),
    uploadMethod: 'PUT',
    expectedSizeBytes: file.sizeBytes,
    expectedMimeType: file.mimeType,
    expectedSha256: file.sha256,
    expiresAt,
    requiredHeaders: Object.freeze({ ...signed.requiredHeaders }),
  });
}

/** Verify storage metadata server-side, then atomically consume the intent and register the file. */
export async function completeFileUpload({ principal, fileId, repository, storage, now = null, clock = () => now ?? Date.now() }) {
  validatePrincipal(principal);
  const startedAt = now ?? clock();
  if (!Number.isSafeInteger(startedAt)) throw new PolicyError('invalid_completion_time', 'Completion time is invalid.');
  requireMethod(repository, 'findUploadIntentForDevice', 'upload_repository_required');
  requireMethod(repository, 'completeUploadIntentAtomically', 'upload_repository_required');
  requireMethod(storage, 'inspectObject', 'upload_storage_required');
  requireMethod(storage, 'quarantineObject', 'upload_storage_required');
  const intent = await repository.findUploadIntentForDevice({
    fileId,
    accountId: principal.accountId,
    deviceId: principal.deviceId,
  });
  if (!intent) throw new PolicyError('upload_intent_not_found', 'Upload intent was not found.');
  if(intent.accountPaused===true)throw new PolicyError('account_collection_paused','Account-wide collection is paused.');
  if(intent.pauseVersionChanged===true)throw new PolicyError('upload_intent_invalidated_by_collection_pause','The upload intent predates a collection pause transition.');
  if (!canIngestCapabilityData({
    capability: 'user_selected_files',
    deviceStatus: intent.deviceStatus,
    ownerGrantEnabled: intent.ownerGrantEnabled,
    deviceConsentEnabled: intent.deviceConsentEnabled,
  })) throw new PolicyError('file_capability_disabled', 'Owner grant and device consent must remain active.');
  if (intent.consumedAt) throw new PolicyError('upload_intent_consumed', 'Upload intent was already consumed.');
  if (Date.parse(intent.expiresAt) <= startedAt) throw new PolicyError('upload_intent_expired', 'Upload intent expired.');

  // The adapter must inspect the stored object itself, not merely echo client
  // supplied Content-Type metadata. It computes the digest and sniffed MIME,
  // and returns clean only after the configured malware scan succeeds.
  const object = await storage.inspectObject({ objectKey: intent.objectKey });
  const matches = object &&
    typeof object.objectVersionId === 'string' && object.objectVersionId.length > 0 && object.objectVersionId.length <= 256 &&
    object.sizeBytes === intent.expectedSizeBytes &&
    typeof object.mimeType === 'string' && object.mimeType.toLowerCase() === intent.expectedMimeType &&
    constantTimeHexEqual(object.sha256, intent.expectedSha256) &&
    object.scanStatus === 'clean' &&
    typeof object.scannerVersion === 'string' && object.scannerVersion.trim() &&
    Number.isFinite(Date.parse(object.scannedAt));
  if (!matches) {
    if (typeof storage.quarantineObject === 'function') {
      await storage.quarantineObject({ objectKey: intent.objectKey, reason: 'upload_metadata_mismatch' });
    }
    throw new PolicyError('upload_object_mismatch', 'Stored object failed metadata, digest or malware-scan verification.');
  }

  const completedAt = clock();
  if (!Number.isSafeInteger(completedAt) || completedAt < startedAt) {
    throw new PolicyError('invalid_completion_time', 'Completion time is invalid.');
  }
  if (Date.parse(intent.expiresAt) <= completedAt) {
    throw new PolicyError('upload_intent_expired', 'Upload intent expired before completion could be committed.');
  }
  if (Date.parse(object.scannedAt) > completedAt) {
    throw new PolicyError('upload_object_mismatch', 'Stored object scan timestamp is invalid.');
  }

  const result = await repository.completeUploadIntentAtomically({
    fileId,
    accountId: principal.accountId,
    deviceId: principal.deviceId,
    objectKey: intent.objectKey,
    verifiedObjectVersionId: object.objectVersionId,
    capabilityGrantId: intent.capabilityGrantId,
    expectedGrantVersion: intent.expectedGrantVersion,
    expectedConsentVersion: intent.expectedConsentVersion,
    verifiedSizeBytes: object.sizeBytes,
    verifiedMimeType: object.mimeType,
    verifiedSha256: object.sha256.toLowerCase(),
    scanStatus: object.scanStatus,
    scannerVersion: object.scannerVersion,
    scannedAt: new Date(object.scannedAt).toISOString(),
    completedAt: new Date(completedAt).toISOString(),
  });
  if (result?.status !== 'completed') {
    if(result?.status==='paused')throw new PolicyError('account_collection_paused','Account-wide collection is paused.');
    if(result?.status==='pause_version_changed')throw new PolicyError('upload_intent_invalidated_by_collection_pause','The upload intent predates a collection pause transition.');
    throw new PolicyError('upload_completion_rejected', 'Upload intent could not be completed.');
  }
  return Object.freeze({ status: 'completed', fileId: result.fileId ?? fileId });
}

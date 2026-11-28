import { canIngestCapabilityData, PolicyError } from './capability-policy.mjs';

const PACKAGE_RE = /^(?:[A-Za-z_][A-Za-z0-9_]*\.)+[A-Za-z_][A-Za-z0-9_]*$/;
const EVENT_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const NOTIFICATION_KEY_HASH_RE = /^[0-9a-f]{64}$/i;
const CATEGORIES = new Set(['system', 'promotion', 'other']);
const PRIVATE_PACKAGE_SEGMENTS = new Set([
  'sms', 'mms', 'message', 'messages', 'messaging', 'chat', 'chats', 'messenger', 'whatsapp', 'telegram',
  'signal', 'discord', 'slack', 'teams', 'wechat', 'viber', 'line', 'kakao', 'snapchat', 'instagram', 'facebook',
  'gmail', 'gm', 'mail', 'outlook', 'authenticator', 'authy', 'duo', 'okta', 'bank', 'banking', 'wallet',
  'finance', 'health', 'medical', 'patient', 'fitbit', 'shealth', 'mychart', 'authenticator2',
]);
const STATUSES = new Set(['active', 'removed']);
export const NOTIFICATION_DISCLOSURE_VERSION = 'notification-metadata-v2';
const MAX_BATCH = 100;
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

export function isPermittedNotificationPackage(value) {
  return typeof value === 'string' && value.length <= 255 && PACKAGE_RE.test(value) &&
    value.split('.').every((segment) => !PRIVATE_PACKAGE_SEGMENTS.has(segment.toLowerCase()));
}

export function parseApprovedNotificationPackages(value) {
  const entries = Array.isArray(value) ? value : typeof value === 'string' ? value.split(',') : [];
  if (entries.length > 100 || typeof value === 'string' && value.length > 25600) return [];
  return [...new Set(entries.map((name) => typeof name === 'string' ? name.trim() : '')
    .filter((name) => isPermittedNotificationPackage(name)))].sort();
}

function validatePrincipal(principal) {
  if (!principal || principal.kind !== 'device' || principal.status !== 'active' || !principal.accountId || !principal.deviceId) {
    throw new PolicyError('device_auth_required', 'An active authenticated device is required.');
  }
}

export function validateNotificationMetadataBatch({ events, allowedPackages, approvedPackages = [], gate, now = Date.now() }) {
  if (!Number.isSafeInteger(now)) throw new PolicyError('invalid_notification_time', 'Server time is invalid.');
  if (!canIngestCapabilityData({
    capability: 'selected_notification_metadata',
    deviceStatus: gate?.deviceStatus,
    ownerGrantEnabled: gate?.ownerGrantEnabled,
    deviceConsentEnabled: gate?.deviceConsentEnabled,
    reportedOsPermissionState: gate?.reportedOsPermissionState,
  })) throw new PolicyError('notification_capability_disabled', 'Owner grant, device consent and Android notification access are required.');
  if (!Array.isArray(events) || events.length < 1 || events.length > MAX_BATCH) {
    throw new PolicyError('invalid_notification_batch', `Notification metadata batch must contain 1-${MAX_BATCH} events.`);
  }
  if (!Array.isArray(allowedPackages) || allowedPackages.length === 0) {
    throw new PolicyError('notification_allowlist_empty', 'The owner has not selected any notification apps.');
  }
  if (!gate.grantVersion || !gate.consentVersion || !Number.isSafeInteger(gate.allowlistVersion) ||
      allowedPackages.some((name) => typeof name !== 'string' || !PACKAGE_RE.test(name))) {
    throw new PolicyError('notification_gate_incomplete', 'The notification grant, consent and allowlist versions are incomplete.');
  }
  if (allowedPackages.some((name) => !isPermittedNotificationPackage(name) || !approvedPackages.includes(name))) {
    throw new PolicyError('notification_private_app_forbidden', 'Private, messaging, social, financial, authentication and health apps are excluded.');
  }
  const allowlist = new Set(allowedPackages);
  const seenIds = new Set();
  let previousSequence = 0;
  return events.map((event) => {
    if (!event || typeof event !== 'object' || Array.isArray(event)) throw new PolicyError('invalid_notification_event', 'Notification event must be an object.');
    const allowedKeys = new Set(['eventId', 'sequence', 'packageName', 'appLabel', 'category', 'postedAt', 'notificationKeyHash', 'status']);
    if (Object.keys(event).some((key) => !allowedKeys.has(key))) {
      throw new PolicyError('notification_content_forbidden', 'Notification titles, text, people and raw content are not accepted.');
    }
    if (typeof event.eventId !== 'string' || !EVENT_ID_RE.test(event.eventId) || seenIds.has(event.eventId)) {
      throw new PolicyError('invalid_notification_event_id', 'Notification event IDs must be unique UUIDs within the batch.');
    }
    seenIds.add(event.eventId);
    if (!Number.isSafeInteger(event.sequence) || event.sequence < 1 || event.sequence <= previousSequence) {
      throw new PolicyError('invalid_notification_sequence', 'Notification sequence must be strictly increasing within the batch.');
    }
    previousSequence = event.sequence;
    if (!isPermittedNotificationPackage(event.packageName) || !approvedPackages.includes(event.packageName)) {
      throw new PolicyError('notification_private_app_forbidden', 'Private, messaging, social, financial, authentication and health apps are excluded.');
    }
    if (!allowlist.has(event.packageName)) {
      throw new PolicyError('notification_app_not_allowed', "Notification source app is not on the owner's allowlist.");
    }
    if (typeof event.appLabel !== 'string' || !event.appLabel.trim() || event.appLabel.length > 80 || /[\u0000-\u001f\u007f]/.test(event.appLabel)) {
      throw new PolicyError('invalid_notification_app_label', 'Notification source app label is invalid.');
    }
    if (typeof event.notificationKeyHash !== 'string' || !NOTIFICATION_KEY_HASH_RE.test(event.notificationKeyHash)) {
      throw new PolicyError('invalid_notification_key', 'Notification key hash is invalid.');
    }
    if (!CATEGORIES.has(event.category)) throw new PolicyError('invalid_notification_category', 'Notification category is invalid.');
    if (!STATUSES.has(event.status)) throw new PolicyError('invalid_notification_status', 'Notification status is invalid.');
    const postedAt = Date.parse(event.postedAt);
    if (!Number.isFinite(postedAt) || postedAt < now - MAX_AGE_MS || postedAt > now + 5 * 60 * 1000) {
      throw new PolicyError('invalid_notification_time', 'Notification timestamp is outside the accepted window.');
    }
    return Object.freeze({
      eventId: event.eventId.toLowerCase(),
      sequence: event.sequence,
      packageName: event.packageName,
      appLabel: event.appLabel.trim(),
      category: event.category,
      postedAt: new Date(postedAt).toISOString(),
      notificationKeyHash: event.notificationKeyHash.toLowerCase(),
      status: event.status,
    });
  });
}

/** The repository rechecks grants, consent, allowlist version and sequence atomically. */
export async function ingestNotificationMetadataBatch({ principal, events, repository, approvedPackages = [], now = Date.now(), requiredPrivacyNoticeVersion = 'privacy-notice-v3', requiredOwnerGrantVersion = 'owner-grant-v1', requiredConsentVersion = NOTIFICATION_DISCLOSURE_VERSION }) {
  validatePrincipal(principal);
  if (!Number.isSafeInteger(now)) throw new PolicyError('invalid_notification_time', 'Server time is invalid.');
  if (!repository || typeof repository.getNotificationGate !== 'function' || typeof repository.ingestNotificationMetadataAtomically !== 'function') {
    throw new PolicyError('atomic_notification_repository_required', 'An atomic notification metadata repository is required.');
  }
  const gate = await repository.getNotificationGate({
    accountId: principal.accountId,
    deviceId: principal.deviceId,
    capability: 'selected_notification_metadata',
  });
  if(gate?.accountPaused===true)throw new PolicyError('account_collection_paused','Account-wide collection is paused.');
  if(gate?.grantDisclosureVersion!==requiredOwnerGrantVersion||gate?.consentVersion!==requiredConsentVersion)
    throw new PolicyError('notification_capability_disabled','The current owner grant and notification consent disclosures are required.');
  const normalized = validateNotificationMetadataBatch({ events, allowedPackages: gate?.allowedPackages, approvedPackages, gate, now });
  return repository.ingestNotificationMetadataAtomically({
    accountId: principal.accountId,
    deviceId: principal.deviceId,
    events: normalized,
    expectedGrantVersion: gate.grantVersion,
    expectedGrantDisclosureVersion: requiredOwnerGrantVersion,
    expectedConsentVersion: gate.consentVersion,
    expectedAcceptedConsentVersion: requiredConsentVersion,
    expectedAllowlistVersion: gate.allowlistVersion,
    requiredPrivacyNoticeVersion,
    receivedAt: new Date(now).toISOString(),
  });
}

/** Owner-only, versioned allowlist. An empty list is an immediate disable. */
export function applyNotificationAppAllowlist(principal, device, current, update, approvedPackages = []) {
  if (!principal || principal.kind !== 'user' || principal.status !== 'active' || principal.role !== 'owner' ||
      !principal.accountId || principal.accountId !== device?.accountId || device?.status !== 'active' ||
      typeof principal.userId !== 'string' || !principal.userId.trim()) {
    throw new PolicyError('owner_role_required', 'Only the account owner can select notification apps.');
  }
  if (!update || !Array.isArray(update.packages) || update.packages.length > 20 ||
      !Number.isSafeInteger(update.expectedVersion) || update.expectedVersion < 0) {
    throw new PolicyError('invalid_notification_allowlist', 'At most 20 notification apps may be selected.');
  }
  if (update.grantVersion !== NOTIFICATION_DISCLOSURE_VERSION) {
    throw new PolicyError('unsupported_notification_disclosure', 'The current notification disclosure must be accepted before changing the allowlist.');
  }
  const currentVersion = Number.isSafeInteger(current?.version) ? current.version : 0;
  if (update.packages.length > 0 && update.expectedVersion !== currentVersion) {
    throw new PolicyError('stale_notification_allowlist', 'Notification app selection changed; reload before enabling.');
  }
  if (update.packages.some((name) => typeof name === 'string' && PACKAGE_RE.test(name) &&
      (!isPermittedNotificationPackage(name) || !approvedPackages.includes(name)))) {
    throw new PolicyError('notification_private_app_forbidden', 'Private, messaging, social, financial, authentication and health apps are excluded.');
  }
  if (new Set(update.packages).size !== update.packages.length || update.packages.some((name) => !isPermittedNotificationPackage(name))) {
    throw new PolicyError('invalid_notification_package', 'Notification app package names are invalid or duplicated.');
  }
  return Object.freeze({
    packages: Object.freeze([...update.packages].sort()),
    version: currentVersion + 1,
    grantVersion: update.grantVersion,
    updatedByUserId: principal.userId,
    enabled: update.packages.length > 0,
  });
}

/** Owner-scoped read/replace; persistence must recheck ownership and version atomically. */
export async function updateNotificationAppAllowlist({ principal, deviceId, update, repository, approvedPackages = [] }) {
  if (!repository || typeof repository.findOwnedDevice !== 'function' ||
      typeof repository.getNotificationAppAllowlist !== 'function' ||
      typeof repository.replaceNotificationAppAllowlistAtomically !== 'function') {
    throw new PolicyError('atomic_notification_allowlist_repository_required', 'An atomic owner-scoped allowlist repository is required.');
  }
  const device = await repository.findOwnedDevice({ accountId: principal?.accountId, deviceId });
  if (!device) throw new PolicyError('device_not_found', 'Device was not found in this account.');
  const current = await repository.getNotificationAppAllowlist({ accountId: principal.accountId, deviceId });
  const next = applyNotificationAppAllowlist(principal, device, current, update, approvedPackages);
  return repository.replaceNotificationAppAllowlistAtomically({
    accountId: principal.accountId,
    deviceId,
    expectedVersion: current?.version ?? 0,
    forceDisable: next.packages.length === 0,
    next,
  });
}

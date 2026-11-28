export const CAPABILITIES = Object.freeze([
  'device_health',
  'installed_app_inventory',
  'location',
  'selected_notification_metadata',
  'user_selected_files',
]);

const OS_PERMISSION_REQUIRED = new Set(['location', 'selected_notification_metadata']);

export class PolicyError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'PolicyError';
    this.code = code;
  }
}

/**
 * Validate a user-initiated capability state update. A server grant is never
 * treated as proof that Android granted the corresponding OS permission.
 */
export function applyCapabilityUpdate(current, update, { acceptedConsentVersions, serverGrantEnabled = false }) {
  if (!update || !CAPABILITIES.includes(update.capability)) {
    throw new PolicyError('unknown_capability', 'Capability is not supported.');
  }
  if (typeof update.enabled !== 'boolean') {
    throw new PolicyError('invalid_enabled', 'enabled must be a boolean.');
  }
  if (typeof update.consentVersion !== 'string' || !update.consentVersion.trim()) {
    throw new PolicyError('missing_consent', 'A consent version is required.');
  }
  const permissionState = update.osPermissionState ?? 'unknown';
  if (!['granted', 'denied', 'not_required', 'unknown'].includes(permissionState)) {
    throw new PolicyError('invalid_permission_state', 'OS permission state is invalid.');
  }
  const currentVersion = Number.isSafeInteger(current?.version) ? current.version : 0;

  // Disabling is always permitted, even if the client is on an old consent version.
  if (!update.enabled) {
    return Object.freeze({
      capability: update.capability,
      enabled: false,
      state: 'disabled',
      consentVersion: update.consentVersion,
      osPermissionState: permissionState,
      version: currentVersion + 1,
    });
  }

  if (update.expectedVersion !== currentVersion) {
    throw new PolicyError('stale_capability_state', 'Capability state changed; reload before enabling it.');
  }
  if (serverGrantEnabled !== true) {
    throw new PolicyError('owner_grant_missing', 'The account owner has not enabled this capability for the device.');
  }
  if (!acceptedConsentVersions?.[update.capability]?.includes(update.consentVersion)) {
    throw new PolicyError('consent_version_not_accepted', 'Consent version is not accepted.');
  }
  if (OS_PERMISSION_REQUIRED.has(update.capability) && permissionState !== 'granted') {
    throw new PolicyError('os_permission_missing', 'The required Android permission is not granted.');
  }

  return Object.freeze({
    capability: update.capability,
    enabled: true,
    state: 'enabled',
    consentVersion: update.consentVersion,
    osPermissionState: permissionState,
    version: currentVersion + 1,
    updatedAt: new Date().toISOString(),
  });
}

/** Fail-closed owner/device authorization for a device-scoped resource. */
export function canAccessDeviceResource(principal, resource) {
  if (!principal || !resource) return false;
  if (principal.kind !== 'device' || principal.status !== 'active') return false;
  if (resource.status === 'deleted' || resource.status === 'revoked') return false;
  return Boolean(
    principal.accountId &&
    principal.deviceId &&
    resource.accountId &&
    resource.deviceId &&
    principal.accountId === resource.accountId &&
    principal.deviceId === resource.deviceId,
  );
}

/** Account-scoped read access for owner/admin/reader dashboard principals. */
export function canReadOwnerDevice(principal, device) {
  if (!principal || !device || principal.kind !== 'user' || principal.status !== 'active') return false;
  if (!['owner', 'admin', 'reader'].includes(principal.role)) return false;
  return Boolean(principal.accountId && device.accountId && principal.accountId === device.accountId && device.status !== 'deleted');
}

/** Only the account owner may create/revoke capability grants. */
export function canManageDeviceCapabilities(principal, device) {
  return canReadOwnerDevice(principal, device) && principal.role === 'owner' && device.status === 'active';
}

/** Apply an account-owner grant update independently from device consent. */
export function applyOwnerCapabilityGrant(principal, device, current, update, { acceptedGrantVersions }) {
  if (!canManageDeviceCapabilities(principal, device) || typeof principal.userId !== 'string' || !principal.userId.trim()) {
    throw new PolicyError('owner_role_required', 'Only the account owner can grant device capabilities.');
  }
  if (!update || !CAPABILITIES.includes(update.capability) || typeof update.enabled !== 'boolean') {
    throw new PolicyError('invalid_owner_grant', 'Owner capability grant update is invalid.');
  }
  if (typeof update.grantVersion !== 'string' || !update.grantVersion.trim()) {
    throw new PolicyError('missing_grant_version', 'A grant disclosure version is required.');
  }
  const currentVersion = Number.isSafeInteger(current?.version) ? current.version : 0;
  if (update.enabled && update.expectedVersion !== currentVersion) {
    throw new PolicyError('stale_owner_grant', 'Owner grant state changed; reload before enabling it.');
  }
  if (update.enabled && !acceptedGrantVersions?.[update.capability]?.includes(update.grantVersion)) {
    throw new PolicyError('grant_version_not_accepted', 'Owner grant disclosure version is not accepted.');
  }
  return Object.freeze({
    capability: update.capability,
    enabled: update.enabled,
    version: currentVersion + 1,
    grantVersion: update.grantVersion,
    grantedByUserId: principal.userId,
    state: update.enabled ? 'enabled' : 'disabled',
  });
}

/** Gate data ingestion on owner grant, device consent and active device state. */
export function canIngestCapabilityData({ capability, deviceStatus, accountPaused = false, ownerGrantEnabled, deviceConsentEnabled, reportedOsPermissionState }) {
  if (!CAPABILITIES.includes(capability) || deviceStatus !== 'active' || accountPaused === true) return false;
  if (ownerGrantEnabled !== true || deviceConsentEnabled !== true) return false;
  if (OS_PERMISSION_REQUIRED.has(capability) && reportedOsPermissionState !== 'granted') return false;
  return true;
}

import { canIngestCapabilityData, PolicyError } from './capability-policy.mjs';

const PACKAGE_RE = /^(?:[A-Za-z_][A-Za-z0-9_]*\.)+[A-Za-z_][A-Za-z0-9_]*$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MAX_PACKAGES = 500;
const MAX_CAPTURE_AGE_MS = 24 * 60 * 60 * 1000;

function validatePrincipal(principal) {
  if (!principal || principal.kind !== 'device' || principal.status !== 'active' || !principal.accountId || !principal.deviceId) {
    throw new PolicyError('device_auth_required', 'An active authenticated device is required.');
  }
}

export function validateInstalledAppSnapshot({ snapshot, gate, now = Date.now() }) {
  if (!Number.isSafeInteger(now)) throw new PolicyError('invalid_snapshot_time', 'Server time is invalid.');
  if (gate?.accountPaused === true) throw new PolicyError('account_collection_paused', 'Account-wide collection is paused.');
  if (!canIngestCapabilityData({
    capability: 'installed_app_inventory',
    deviceStatus: gate?.deviceStatus,
    ownerGrantEnabled: gate?.ownerGrantEnabled,
    deviceConsentEnabled: gate?.deviceConsentEnabled,
  })) {
    const error = new PolicyError('installed_apps_disabled', 'Owner grant and device consent are required.');
    error.status = 403;
    throw error;
  }
  if (!gate.grantVersion || !gate.consentVersion) throw new PolicyError('installed_apps_gate_incomplete', 'Capability grant and consent versions are required.');
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot) ||
      Object.keys(snapshot).some((key) => !['snapshotId', 'sequence', 'capturedAt', 'packages'].includes(key))) {
    throw new PolicyError('invalid_installed_app_snapshot', 'Installed-app snapshot shape is invalid.');
  }
  if (typeof snapshot.snapshotId !== 'string' || !UUID_RE.test(snapshot.snapshotId) ||
      !Number.isSafeInteger(snapshot.sequence) || snapshot.sequence < 1 ||
      !Array.isArray(snapshot.packages) || snapshot.packages.length > MAX_PACKAGES) {
    throw new PolicyError('invalid_installed_app_snapshot', 'Snapshot ID, sequence or package count is invalid.');
  }
  const capturedAt = Date.parse(snapshot.capturedAt);
  if (!Number.isFinite(capturedAt) || capturedAt < now - MAX_CAPTURE_AGE_MS || capturedAt > now + 5 * 60 * 1000) {
    throw new PolicyError('invalid_snapshot_time', 'Snapshot timestamp is outside the accepted window.');
  }
  const seen = new Set();
  const packages = snapshot.packages.map((item) => {
    if (!item || typeof item !== 'object' || Array.isArray(item) ||
        Object.keys(item).some((key) => !['packageName', 'label', 'versionName', 'versionCode', 'systemApp'].includes(key))) {
      throw new PolicyError('invalid_installed_app_record', 'Installed-app record contains unsupported fields.');
    }
    if (typeof item.packageName !== 'string' || !PACKAGE_RE.test(item.packageName) || seen.has(item.packageName)) {
      throw new PolicyError('invalid_installed_app_package', 'Package names must be valid and unique.');
    }
    seen.add(item.packageName);
    if (item.label !== undefined && item.label !== null && (typeof item.label !== 'string' || item.label.length > 100) ||
        item.versionName !== undefined && item.versionName !== null && (typeof item.versionName !== 'string' || item.versionName.length > 40) ||
        item.versionCode !== undefined && item.versionCode !== null && (!Number.isSafeInteger(item.versionCode) || item.versionCode < 0) ||
        typeof item.systemApp !== 'boolean') {
      throw new PolicyError('invalid_installed_app_record', 'Installed-app metadata is invalid.');
    }
    return Object.freeze({
      packageName: item.packageName,
      label: item.label?.trim() || null,
      versionName: item.versionName ?? null,
      versionCode: item.versionCode ?? null,
      systemApp: item.systemApp,
    });
  });
  return Object.freeze({
    snapshotId: snapshot.snapshotId.toLowerCase(),
    sequence: snapshot.sequence,
    capturedAt: new Date(capturedAt).toISOString(),
    packages: Object.freeze(packages),
  });
}

/** Snapshot replacement and sequence advancement must be one repository transaction. */
export async function ingestInstalledAppSnapshot({ principal, snapshot, repository, now = Date.now() }) {
  validatePrincipal(principal);
  if (!repository || typeof repository.getInstalledAppsGate !== 'function' || typeof repository.saveInstalledAppSnapshotAtomically !== 'function') {
    throw new PolicyError('atomic_installed_apps_repository_required', 'An atomic installed-app repository is required.');
  }
  const gate = await repository.getInstalledAppsGate({
    accountId: principal.accountId,
    deviceId: principal.deviceId,
    capability: 'installed_app_inventory',
  });
  const normalized = validateInstalledAppSnapshot({ snapshot, gate, now });
  return repository.saveInstalledAppSnapshotAtomically({
    accountId: principal.accountId,
    deviceId: principal.deviceId,
    snapshot: normalized,
    expectedGrantVersion: gate.grantVersion,
    expectedConsentVersion: gate.consentVersion,
    receivedAt: new Date(now).toISOString(),
  });
}

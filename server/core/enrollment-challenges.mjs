import { createHash, createHmac, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { PolicyError } from './capability-policy.mjs';
import { hashOpaqueToken } from './device-credentials.mjs';
import { isValidDeviceInfo } from './device-info.mjs';

const DEFAULT_CHALLENGE_TTL_MS = 15 * 60 * 1000;
const MAX_APPROVAL_ATTEMPTS = 5;
const DEFAULT_ACCESS_TTL_MS = 5 * 60 * 1000;
const DEFAULT_REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_ACCESS_TTL_MS = 15 * 60 * 1000;
const MAX_REFRESH_TTL_MS = 90 * 24 * 60 * 60 * 1000;

const hashSecret = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
// Bind the low-entropy approval code to the high-entropy challenge. A database
// dump alone cannot be used to brute-force the 8-digit code offline.
const approvalCodeVerifier = (challenge, code) => createHmac('sha256', challenge).update(code, 'utf8').digest('hex');

function requireMethod(repository, method) {
  if (!repository || typeof repository[method] !== 'function') {
    throw new PolicyError('atomic_enrollment_repository_required', `Repository must implement ${method} atomically.`);
  }
}

export async function createEnrollmentChallenge({
  accountId,
  label = 'Device',
  repository,
  now = Date.now(),
  ttlMs = DEFAULT_CHALLENGE_TTL_MS,
  createChallenge = () => randomBytes(32).toString('base64url'),
  createApprovalCode = () => String(randomInt(0, 100000000)).padStart(8, '0'),
}) {
  if (typeof accountId !== 'string' || !accountId.trim()) throw new PolicyError('invalid_account', 'Authenticated account is required.');
  if (typeof label !== 'string' || !label.trim() || label.length > 80) throw new PolicyError('invalid_device_label', 'Device label must contain 1-80 characters.');
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(ttlMs) || ttlMs < 60000 || ttlMs > DEFAULT_CHALLENGE_TTL_MS) {
    throw new PolicyError('invalid_challenge_ttl', 'Enrollment challenge lifetime is invalid.');
  }
  requireMethod(repository, 'createEnrollmentChallengeAtomically');
  const id = randomUUID();
  const challenge = createChallenge();
  const approvalCode = createApprovalCode();
  if (typeof challenge !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(challenge) || typeof approvalCode !== 'string' || !/^\d{8}$/.test(approvalCode)) {
    throw new PolicyError('invalid_challenge_generator', 'Challenge generator returned an invalid value.');
  }
  const expiresAt = new Date(now + ttlMs).toISOString();
  await repository.createEnrollmentChallengeAtomically({
    id,
    accountId,
    label: label.trim(),
    challengeHash: hashSecret(challenge),
    approvalCodeVerifier: approvalCodeVerifier(challenge, approvalCode),
    expiresAt,
    attemptLimit: MAX_APPROVAL_ATTEMPTS,
    createdAt: new Date(now).toISOString(),
  });
  return { id, challenge, approvalCode, expiresAt };
}

/**
 * Redeem and consume an enrollment challenge in the same transaction that
 * creates the device and its first credential family. Failed approval codes
 * increment a bounded counter atomically; callers receive generic failures.
 */
export async function redeemEnrollmentChallenge({
  challenge,
  approvalCode,
  installationId,
  deviceInfo,
  consentVersion,
  privacyNoticeVersion,
  privacyNoticeAcceptedAt,
  requiredPrivacyNoticeVersion = 'privacy-notice-v2',
  repository,
  now = Date.now(),
  accessTtlMs = DEFAULT_ACCESS_TTL_MS,
  refreshTtlMs = DEFAULT_REFRESH_TTL_MS,
  createToken = () => randomBytes(32).toString('base64url'),
}) {
  requireMethod(repository, 'redeemEnrollmentChallengeAtomically');
  if (typeof challenge !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(challenge) || !/^\d{8}$/.test(approvalCode ?? '')) {
    throw new PolicyError('enrollment_invalid', 'Enrollment could not be completed.');
  }
  if (typeof installationId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(installationId)) {
    throw new PolicyError('invalid_installation_id', 'installationId must be a UUID.');
  }
  if (!isValidDeviceInfo(deviceInfo)) {
    throw new PolicyError('invalid_device_info', 'Device information is invalid.');
  }
  if (typeof consentVersion !== 'string' || !consentVersion.trim() || consentVersion.length > 32) {
    throw new PolicyError('missing_consent_version', 'An explicit consent version is required.');
  }
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(accessTtlMs) || accessTtlMs < 1000 || accessTtlMs > MAX_ACCESS_TTL_MS ||
      !Number.isSafeInteger(refreshTtlMs) || refreshTtlMs <= accessTtlMs || refreshTtlMs > MAX_REFRESH_TTL_MS) {
    throw new PolicyError('invalid_credential_ttl', 'Credential expiry settings are invalid.');
  }
  if(typeof requiredPrivacyNoticeVersion!=='string'||!requiredPrivacyNoticeVersion.trim()||requiredPrivacyNoticeVersion.length>32||
    privacyNoticeVersion!==requiredPrivacyNoticeVersion||typeof privacyNoticeAcceptedAt!=='string'||
    !Number.isFinite(Date.parse(privacyNoticeAcceptedAt))||new Date(Date.parse(privacyNoticeAcceptedAt)).toISOString()!==privacyNoticeAcceptedAt||
    Date.parse(privacyNoticeAcceptedAt)>now+5*60*1000)throw new PolicyError('privacy_notice_required','The current privacy notice must be accepted before enrollment.');

  const accessToken = createToken();
  const refreshToken = createToken();
  if (accessToken === refreshToken) throw new PolicyError('token_generator_collision', 'Token generator returned duplicate values.');
  const familyId = randomUUID();
  const accessExpiresAt = new Date(now + accessTtlMs).toISOString();
  const refreshExpiresAt = new Date(now + refreshTtlMs).toISOString();
  const result = await repository.redeemEnrollmentChallengeAtomically({
    challengeHash: hashSecret(challenge),
    approvalCodeVerifier: approvalCodeVerifier(challenge, approvalCode),
    installationId,
    deviceInfo: Object.freeze({ ...deviceInfo }),
    consentVersion,
    privacyNoticeVersion,
    privacyNoticeAcceptedAt,
    requiredPrivacyNoticeVersion,
    now: new Date(now).toISOString(),
    attemptLimit: MAX_APPROVAL_ATTEMPTS,
    credential: {
      familyId,
      accessTokenHash: hashOpaqueToken(accessToken),
      refreshTokenHash: hashOpaqueToken(refreshToken),
      accessExpiresAt,
      refreshExpiresAt,
    },
  });

  if (result?.status === 'locked') throw new PolicyError('enrollment_locked', 'Enrollment could not be completed. Try creating a new request.');
  if (result?.status !== 'approved') throw new PolicyError('enrollment_invalid', 'Enrollment could not be completed.');
  return { deviceId: result.deviceId, accessToken, accessExpiresAt, refreshToken, refreshExpiresAt };
}

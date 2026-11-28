import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { PolicyError } from './capability-policy.mjs';

const DEFAULT_ACCESS_TTL_MS = 5 * 60 * 1000;
const DEFAULT_REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const MAX_ACCESS_TTL_MS = 15 * 60 * 1000;
const MAX_REFRESH_TTL_MS = 90 * 24 * 60 * 60 * 1000;

export function hashOpaqueToken(token) {
  if (typeof token !== 'string' || token.length < 32 || token.length > 512) {
    throw new PolicyError('invalid_token', 'Opaque token has an invalid length.');
  }
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function makeTokenPair({ deviceId, accountId, familyId, now, accessTtlMs, refreshTtlMs, createToken }) {
  const accessToken = createToken();
  const refreshToken = createToken();
  if (accessToken === refreshToken) throw new PolicyError('token_generator_collision', 'Token generator returned duplicate values.');
  const accessExpiresAt = new Date(now + accessTtlMs).toISOString();
  const refreshExpiresAt = new Date(now + refreshTtlMs).toISOString();
  return {
    response: { deviceId, accessToken, accessExpiresAt, refreshToken, refreshExpiresAt },
    record: {
      familyId,
      deviceId,
      accountId,
      accessTokenHash: hashOpaqueToken(accessToken),
      refreshTokenHash: hashOpaqueToken(refreshToken),
      accessExpiresAt,
      refreshExpiresAt,
    },
  };
}

function requireRepositoryMethod(repository, method) {
  if (!repository || typeof repository[method] !== 'function') {
    throw new PolicyError('credential_repository_required', `Repository must implement ${method} atomically.`);
  }
}

/** Issue a new credential family. Repository must persist hashes only. */
export async function issueDeviceCredentials({
  deviceId,
  accountId,
  repository,
  now = Date.now(),
  accessTtlMs = DEFAULT_ACCESS_TTL_MS,
  refreshTtlMs = DEFAULT_REFRESH_TTL_MS,
  createToken = () => randomBytes(32).toString('base64url'),
}) {
  if (!deviceId || !accountId) throw new PolicyError('invalid_device_identity', 'deviceId and accountId are required.');
  requireRepositoryMethod(repository, 'createCredentialFamilyAtomically');
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(accessTtlMs) || accessTtlMs < 1000 || accessTtlMs > MAX_ACCESS_TTL_MS ||
      !Number.isSafeInteger(refreshTtlMs) || refreshTtlMs <= accessTtlMs || refreshTtlMs > MAX_REFRESH_TTL_MS) {
    throw new PolicyError('invalid_credential_ttl', 'Credential expiry settings are invalid.');
  }
  const familyId = randomUUID();
  const pair = makeTokenPair({ deviceId, accountId, familyId, now, accessTtlMs, refreshTtlMs, createToken });
  await repository.createCredentialFamilyAtomically({ ...pair.record, createdAt: new Date(now).toISOString() });
  return pair.response;
}

/** Verify opaque access token against active device, family and generation state. */
export async function authenticateDeviceAccessToken(token, repository, now = Date.now()) {
  requireRepositoryMethod(repository, 'findCredentialByAccessTokenHash');
  let hash;
  try { hash = hashOpaqueToken(token); } catch { return null; }
  const record = await repository.findCredentialByAccessTokenHash(hash);
  if (!record) return null;
  if (record.deviceStatus !== 'active' || record.familyStatus !== 'active') return null;
  if (record.revokedAt || record.rotatedAt || record.familyRevokedAt) return null;
  if (record.generation !== record.familyGeneration || record.generation !== record.deviceCredentialGeneration) return null;
  if (Date.parse(record.accessExpiresAt) <= now) return null;
  return Object.freeze({
    kind: 'device',
    status: 'active',
    accountId: record.accountId,
    deviceId: record.deviceId,
    credentialFamilyId: record.familyId,
    credentialGeneration: record.generation,
  });
}

/**
 * Rotate refresh credentials. The adapter must atomically consume the old
 * refresh hash, advance family/device generation, and insert the new hashes.
 * Reuse of an already-rotated token must revoke the entire family.
 */
export async function rotateDeviceRefreshToken(token, repository, {
  requestId = null,
  now = Date.now(),
  accessTtlMs = DEFAULT_ACCESS_TTL_MS,
  refreshTtlMs = DEFAULT_REFRESH_TTL_MS,
  createToken = () => randomBytes(32).toString('base64url'),
} = {}) {
  requireRepositoryMethod(repository, 'rotateRefreshTokenAtomically');
  if (!Number.isSafeInteger(now) || !Number.isSafeInteger(accessTtlMs) || accessTtlMs < 1000 || accessTtlMs > MAX_ACCESS_TTL_MS ||
      !Number.isSafeInteger(refreshTtlMs) || refreshTtlMs <= accessTtlMs || refreshTtlMs > MAX_REFRESH_TTL_MS) {
    throw new PolicyError('invalid_credential_ttl', 'Credential expiry settings are invalid.');
  }
  let refreshTokenHash;
  try { refreshTokenHash = hashOpaqueToken(token); } catch {
    throw new PolicyError('invalid_refresh_token', 'Refresh credential is invalid or expired.');
  }
  const nextAccessToken = createToken();
  const nextRefreshToken = createToken();
  if (nextAccessToken === nextRefreshToken) throw new PolicyError('token_generator_collision', 'Token generator returned duplicate values.');

  const result = await repository.rotateRefreshTokenAtomically({
    refreshTokenHash,
    requestId,
    next: {
      accessTokenHash: hashOpaqueToken(nextAccessToken),
      refreshTokenHash: hashOpaqueToken(nextRefreshToken),
      accessExpiresAt: new Date(now + accessTtlMs).toISOString(),
      refreshExpiresAt: new Date(now + refreshTtlMs).toISOString(),
    },
    now: new Date(now).toISOString(),
  });
  if (result?.status === 'replay') {
    throw new PolicyError('refresh_replay', 'Refresh credential replay detected; credential family was revoked.');
  }
  if (result?.status !== 'rotated') {
    throw new PolicyError('invalid_refresh_token', 'Refresh credential is invalid or expired.');
  }
  return {
    deviceId: result.deviceId,
    accessToken: nextAccessToken,
    accessExpiresAt: new Date(now + accessTtlMs).toISOString(),
    refreshToken: nextRefreshToken,
    refreshExpiresAt: new Date(now + refreshTtlMs).toISOString(),
  };
}

/** Mark the device revoked, revoke every credential family and increment generation atomically. */
export async function revokeDeviceCredentials(deviceId, repository, now = Date.now(), actor = { type: 'system', id: 'system' }) {
  requireRepositoryMethod(repository, 'revokeDeviceAndCredentialFamiliesAtomically');
  return repository.revokeDeviceAndCredentialFamiliesAtomically({ deviceId, revokedAt: new Date(now).toISOString(), actorType: actor.type, actorId: actor.id });
}

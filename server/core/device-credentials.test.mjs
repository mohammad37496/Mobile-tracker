import test from 'node:test';
import assert from 'node:assert/strict';
import {
  authenticateDeviceAccessToken,
  hashOpaqueToken,
  issueDeviceCredentials,
  revokeDeviceCredentials,
  rotateDeviceRefreshToken,
} from './device-credentials.mjs';

class MemoryCredentialRepository {
  constructor() {
    this.devices = new Map([['device-1', { accountId: 'account-1', status: 'active', credentialGeneration: 0 }]]);
    this.families = new Map();
    this.records = [];
  }

  async createCredentialFamilyAtomically(record) {
    const device = this.devices.get(record.deviceId);
    if (!device || device.status !== 'active' || device.accountId !== record.accountId) throw new Error('device unavailable');
    const generation = device.credentialGeneration + 1;
    for (const family of this.families.values()) {
      if (family.deviceId === record.deviceId && family.status === 'active') {
        family.status = 'revoked';
        family.revokedAt = record.createdAt;
      }
    }
    for (const existing of this.records) {
      if (existing.deviceId === record.deviceId) existing.revokedAt = record.createdAt;
    }
    device.credentialGeneration = generation;
    this.families.set(record.familyId, { status: 'active', generation, deviceId: record.deviceId, accountId: record.accountId });
    this.records.push({ ...record, generation, rotatedAt: null, revokedAt: null });
    return { generation };
  }

  async findCredentialByAccessTokenHash(accessTokenHash) {
    const record = this.records.find((item) => item.accessTokenHash === accessTokenHash);
    if (!record) return null;
    const family = this.families.get(record.familyId);
    const device = this.devices.get(record.deviceId);
    return {
      ...record,
      familyStatus: family.status,
      familyGeneration: family.generation,
      familyRevokedAt: family.revokedAt ?? null,
      deviceStatus: device.status,
      deviceCredentialGeneration: device.credentialGeneration,
    };
  }

  async rotateRefreshTokenAtomically({ refreshTokenHash, next, now }) {
    const record = this.records.find((item) => item.refreshTokenHash === refreshTokenHash);
    if (!record) return { status: 'invalid' };
    const family = this.families.get(record.familyId);
    const device = this.devices.get(record.deviceId);
    if (record.rotatedAt) {
      family.status = 'revoked';
      family.revokedAt = now;
      device.credentialGeneration += 1;
      for (const item of this.records.filter((entry) => entry.familyId === record.familyId)) item.revokedAt = now;
      return { status: 'replay' };
    }
    if (record.revokedAt || family.status !== 'active' || device.status !== 'active') return { status: 'invalid' };
    if (Date.parse(record.refreshExpiresAt) <= Date.parse(now)) return { status: 'invalid' };
    if (record.generation !== family.generation || record.generation !== device.credentialGeneration) return { status: 'invalid' };

    record.rotatedAt = now;
    family.generation += 1;
    device.credentialGeneration = family.generation;
    this.records.push({
      familyId: record.familyId,
      deviceId: record.deviceId,
      accountId: record.accountId,
      generation: family.generation,
      ...next,
      rotatedAt: null,
      revokedAt: null,
    });
    return { status: 'rotated', deviceId: record.deviceId };
  }

  async revokeDeviceAndCredentialFamiliesAtomically({ deviceId, revokedAt }) {
    const device = this.devices.get(deviceId);
    if (!device) return { status: 'not_found', revokedFamilies: 0 };
    device.status = 'revoked';
    device.credentialGeneration += 1;
    let revokedFamilies = 0;
    for (const family of this.families.values()) {
      if (family.deviceId === deviceId && family.status === 'active') {
        family.status = 'revoked';
        family.revokedAt = revokedAt;
        revokedFamilies += 1;
      }
    }
    for (const record of this.records) if (record.deviceId === deviceId) record.revokedAt = revokedAt;
    return { status: 'revoked', revokedFamilies };
  }
}

test('credential issuance returns opaque secrets but stores only their hashes', async () => {
  const repository = new MemoryCredentialRepository();
  const pair = await issueDeviceCredentials({ deviceId: 'device-1', accountId: 'account-1', repository, now: 1000 });
  assert.equal(pair.deviceId, 'device-1');
  assert.equal(pair.accessToken.length, 43);
  assert.equal(pair.refreshToken.length, 43);
  assert.equal(repository.records[0].accessTokenHash, hashOpaqueToken(pair.accessToken));
  assert.equal(repository.records[0].refreshTokenHash, hashOpaqueToken(pair.refreshToken));
  assert.equal(JSON.stringify(repository.records).includes(pair.refreshToken), false);
});

test('access token requires active device, family and matching credential generation', async () => {
  const repository = new MemoryCredentialRepository();
  const pair = await issueDeviceCredentials({ deviceId: 'device-1', accountId: 'account-1', repository, now: 1000 });
  const principal = await authenticateDeviceAccessToken(pair.accessToken, repository, 2000);
  assert.equal(principal.accountId, 'account-1');
  assert.equal(principal.deviceId, 'device-1');
  assert.equal(await authenticateDeviceAccessToken(pair.accessToken, repository, Date.parse(pair.accessExpiresAt)), null);
  assert.equal(await authenticateDeviceAccessToken('not-a-token', repository), null);
});

test('refresh rotation invalidates old access and refresh credentials', async () => {
  const repository = new MemoryCredentialRepository();
  const first = await issueDeviceCredentials({ deviceId: 'device-1', accountId: 'account-1', repository, now: 1000 });
  const second = await rotateDeviceRefreshToken(first.refreshToken, repository, { now: 2000 });
  assert.equal(await authenticateDeviceAccessToken(first.accessToken, repository, 3000), null);
  assert.equal((await authenticateDeviceAccessToken(second.accessToken, repository, 3000)).deviceId, 'device-1');
  await assert.rejects(() => rotateDeviceRefreshToken(first.refreshToken, repository, { now: 4000 }), { code: 'refresh_replay' });
  assert.equal(await authenticateDeviceAccessToken(second.accessToken, repository, 5000), null);
});

test('concurrent refresh reuse revokes the credential family', async () => {
  const repository = new MemoryCredentialRepository();
  const first = await issueDeviceCredentials({ deviceId: 'device-1', accountId: 'account-1', repository, now: 1000 });
  const outcomes = await Promise.allSettled([
    rotateDeviceRefreshToken(first.refreshToken, repository, { now: 2000 }),
    rotateDeviceRefreshToken(first.refreshToken, repository, { now: 2000 }),
  ]);
  assert.equal(outcomes.filter((item) => item.status === 'fulfilled').length, 1);
  assert.equal(outcomes.filter((item) => item.status === 'rejected' && item.reason.code === 'refresh_replay').length, 1);
  const rotated = outcomes.find((item) => item.status === 'fulfilled').value;
  assert.equal(await authenticateDeviceAccessToken(rotated.accessToken, repository, 3000), null);
});

test('device credential revocation invalidates all issued access tokens', async () => {
  const repository = new MemoryCredentialRepository();
  const pair = await issueDeviceCredentials({ deviceId: 'device-1', accountId: 'account-1', repository, now: 1000 });
  const result = await revokeDeviceCredentials('device-1', repository, 2000);
  assert.equal(result.status, 'revoked');
  assert.equal(await authenticateDeviceAccessToken(pair.accessToken, repository, 3000), null);
  await assert.rejects(() => issueDeviceCredentials({ deviceId: 'device-1', accountId: 'account-1', repository, now: 4000 }));
});

test('a replacement credential family supersedes the previous active family', async () => {
  const repository = new MemoryCredentialRepository();
  const first = await issueDeviceCredentials({ deviceId: 'device-1', accountId: 'account-1', repository, now: 1000 });
  const second = await issueDeviceCredentials({ deviceId: 'device-1', accountId: 'account-1', repository, now: 2000 });
  assert.equal(await authenticateDeviceAccessToken(first.accessToken, repository, 3000), null);
  assert.equal((await authenticateDeviceAccessToken(second.accessToken, repository, 3000)).deviceId, 'device-1');
});

test('unknown and expired refresh tokens fail closed', async () => {
  const repository = new MemoryCredentialRepository();
  await assert.rejects(() => rotateDeviceRefreshToken('x'.repeat(43), repository), { code: 'invalid_refresh_token' });
  const pair = await issueDeviceCredentials({
    deviceId: 'device-1', accountId: 'account-1', repository, now: 1000, accessTtlMs: 1000, refreshTtlMs: 2000,
  });
  await assert.rejects(() => rotateDeviceRefreshToken(pair.refreshToken, repository, { now: 3000 }), { code: 'invalid_refresh_token' });
});

test('credential lifetime configuration is bounded', async () => {
  const repository = new MemoryCredentialRepository();
  await assert.rejects(() => issueDeviceCredentials({
    deviceId: 'device-1', accountId: 'account-1', repository, now: 1000, accessTtlMs: 60 * 60 * 1000,
  }), { code: 'invalid_credential_ttl' });
});

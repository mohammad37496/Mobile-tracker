import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, createHmac, randomUUID } from 'node:crypto';
import { createEnrollmentChallenge, redeemEnrollmentChallenge } from './enrollment-challenges.mjs';

const hash = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
const deviceInfo = {
  manufacturer: 'Example', model: 'Device One', androidVersion: '17', androidSdk: 37, appVersion: '0.1.0',
};
const acceptedPrivacyNotice = (now=2000) => ({privacyNoticeVersion:'privacy-notice-v2',privacyNoticeAcceptedAt:new Date(now).toISOString()});

class AtomicEnrollmentRepository {
  constructor() { this.challenges = new Map(); this.devices = new Map(); this.credentials = []; }

  async createEnrollmentChallengeAtomically(record) {
    this.challenges.set(record.challengeHash, { ...record, attemptCount: 0, consumedAt: null, lockedAt: null });
  }

  async redeemEnrollmentChallengeAtomically(input) {
    const challenge = this.challenges.get(input.challengeHash);
    if (!challenge || challenge.consumedAt || challenge.lockedAt || Date.parse(challenge.expiresAt) <= Date.parse(input.now)) return { status: 'invalid' };
    if (challenge.approvalCodeVerifier !== input.approvalCodeVerifier) {
      challenge.attemptCount += 1;
      if (challenge.attemptCount >= input.attemptLimit) {
        challenge.lockedAt = input.now;
        return { status: 'locked' };
      }
      return { status: 'invalid' };
    }
    const duplicateInstallation = [...this.devices.values()].some((device) => device.accountId === challenge.accountId && device.installationId === input.installationId);
    if (duplicateInstallation) return { status: 'invalid' };
    const deviceId = randomUUID();
    this.devices.set(deviceId, {
      id: deviceId,
      accountId: challenge.accountId,
      installationId: input.installationId,
      deviceInfo: input.deviceInfo,
      consentVersion: input.consentVersion,
      privacyNoticeVersion: input.privacyNoticeVersion,
      privacyNoticeAcceptedAt: input.privacyNoticeAcceptedAt,
      status: 'active',
      credentialGeneration: 1,
    });
    this.credentials.push({ ...input.credential, deviceId, accountId: challenge.accountId, generation: 1 });
    challenge.consumedAt = input.now;
    return { status: 'approved', deviceId };
  }
}

async function createFixture(repository, now = 1000) {
  return createEnrollmentChallenge({
    accountId: 'account-owner-1',
    repository,
    now,
    createChallenge: () => 'C'.repeat(43),
    createApprovalCode: () => '12345678',
  });
}

test('challenge creation returns a high-entropy secret and stores only hashes', async () => {
  const repository = new AtomicEnrollmentRepository();
  const challenge = await createFixture(repository);
  const stored = repository.challenges.get(hash(challenge.challenge));
  assert.equal(challenge.challenge.length, 43);
  assert.match(challenge.approvalCode, /^\d{8}$/);
  assert.equal(stored.accountId, 'account-owner-1');
  assert.equal(stored.approvalCodeVerifier, createHmac('sha256', challenge.challenge).update(challenge.approvalCode, 'utf8').digest('hex'));
  assert.notEqual(stored.approvalCodeVerifier, hash(challenge.approvalCode));
  assert.equal(JSON.stringify(stored).includes(challenge.challenge), false);
  assert.equal(JSON.stringify(stored).includes(challenge.approvalCode), false);
});

test('successful enrollment consumes challenge and creates device credentials atomically', async () => {
  const repository = new AtomicEnrollmentRepository();
  const challenge = await createFixture(repository);
  const result = await redeemEnrollmentChallenge({
    challenge: challenge.challenge,
    approvalCode: challenge.approvalCode,
    installationId: '00000000-0000-4000-8000-000000000010',
    deviceInfo,
    consentVersion: '2026-01',
    ...acceptedPrivacyNotice(2000),
    repository,
    now: 2000,
  });
  assert.equal(repository.devices.get(result.deviceId).accountId, 'account-owner-1');
  assert.equal(repository.devices.get(result.deviceId).status, 'active');
  assert.equal(repository.devices.get(result.deviceId).privacyNoticeVersion,'privacy-notice-v2');
  assert.equal(repository.devices.get(result.deviceId).privacyNoticeAcceptedAt,new Date(2000).toISOString());
  assert.equal(repository.credentials.length, 1);
  assert.equal(repository.credentials[0].accessTokenHash, hash(result.accessToken));
  assert.equal(repository.credentials[0].refreshTokenHash, hash(result.refreshToken));
  assert.equal(repository.challenges.get(hash(challenge.challenge)).consumedAt, new Date(2000).toISOString());
  await assert.rejects(() => redeemEnrollmentChallenge({
    challenge: challenge.challenge, approvalCode: challenge.approvalCode,
    installationId: '00000000-0000-4000-8000-000000000011', deviceInfo,
    consentVersion: '2026-01', repository, now: 3000,
    ...acceptedPrivacyNotice(3000),
  }), { code: 'enrollment_invalid' });
});

test('approval-code attempts are counted and locked after five failures', async () => {
  const repository = new AtomicEnrollmentRepository();
  const challenge = await createFixture(repository);
  const redeem = () => redeemEnrollmentChallenge({
    challenge: challenge.challenge, approvalCode: '00000000',
    installationId: '00000000-0000-4000-8000-000000000020', deviceInfo,
    consentVersion: '2026-01', repository, now: 2000,
    ...acceptedPrivacyNotice(2000),
  });
  for (let attempt = 0; attempt < 4; attempt += 1) await assert.rejects(redeem, { code: 'enrollment_invalid' });
  await assert.rejects(redeem, { code: 'enrollment_locked' });
  assert.equal(repository.challenges.get(hash(challenge.challenge)).attemptCount, 5);
});

test('expired challenges fail and do not create a device', async () => {
  const repository = new AtomicEnrollmentRepository();
  const challenge = await createFixture(repository, 1000);
  await assert.rejects(() => redeemEnrollmentChallenge({
    challenge: challenge.challenge, approvalCode: challenge.approvalCode,
    installationId: '00000000-0000-4000-8000-000000000030', deviceInfo,
    consentVersion: '2026-01', repository, now: Date.parse(challenge.expiresAt),
    ...acceptedPrivacyNotice(Date.parse(challenge.expiresAt)),
  }), { code: 'enrollment_invalid' });
  assert.equal(repository.devices.size, 0);
});

test('concurrent redemption of one challenge creates at most one device', async () => {
  const repository = new AtomicEnrollmentRepository();
  const challenge = await createFixture(repository);
  const redeem = () => redeemEnrollmentChallenge({
    challenge: challenge.challenge, approvalCode: challenge.approvalCode,
    installationId: '00000000-0000-4000-8000-000000000040', deviceInfo,
    consentVersion: '2026-01', repository, now: 2000,
    ...acceptedPrivacyNotice(2000),
  });
  const results = await Promise.allSettled([redeem(), redeem()]);
  assert.equal(results.filter((item) => item.status === 'fulfilled').length, 1);
  assert.equal(results.filter((item) => item.status === 'rejected' && item.reason.code === 'enrollment_invalid').length, 1);
  assert.equal(repository.devices.size, 1);
});

test('enrollment rejects unrecognized device fields instead of storing arbitrary client data', async () => {
  const repository = new AtomicEnrollmentRepository();
  const challenge = await createFixture(repository);
  await assert.rejects(() => redeemEnrollmentChallenge({
    challenge: challenge.challenge, approvalCode: challenge.approvalCode,
    installationId: '00000000-0000-4000-8000-000000000050',
    deviceInfo: { ...deviceInfo, serialNumber: 'must-not-be-collected' },
    consentVersion: '2026-01', repository, now: 2000,
    ...acceptedPrivacyNotice(2000),
  }), { code: 'invalid_device_info' });
  assert.equal(repository.devices.size, 0);
});

test('challenge redemption rejects a missing, stale or non-canonical privacy notice receipt before consuming the challenge',async()=>{
  const repository=new AtomicEnrollmentRepository();
  const challenge=await createFixture(repository);
  const base={challenge:challenge.challenge,approvalCode:challenge.approvalCode,installationId:'00000000-0000-4000-8000-000000000060',deviceInfo,consentVersion:'2026-01',repository,now:2000};
  await assert.rejects(()=>redeemEnrollmentChallenge(base),{code:'privacy_notice_required'});
  await assert.rejects(()=>redeemEnrollmentChallenge({...base,privacyNoticeVersion:'privacy-notice-v0',privacyNoticeAcceptedAt:new Date(2000).toISOString()}),{code:'privacy_notice_required'});
  await assert.rejects(()=>redeemEnrollmentChallenge({...base,...acceptedPrivacyNotice(2000),privacyNoticeAcceptedAt:'2000-01-01T00:00:02Z'}),{code:'privacy_notice_required'});
  assert.equal(repository.devices.size,0);
  assert.equal(repository.challenges.get(hash(challenge.challenge)).consumedAt,null);
});

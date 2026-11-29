import test from 'node:test';
import assert from 'node:assert/strict';
import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { createApiServer } from './server.mjs';
import { DataRequestRepository } from '../db/data-request-repository.mjs';
import { issueDeviceCredentials } from '../core/device-credentials.mjs';
import { hashOwnerPassword } from './owner-password-auth.mjs';
import { openPushToken } from '../core/firebase-push.mjs';

class EmbeddedPostgresPool {
  constructor(database) { this.database = database; }
  async query(sql, params = []) {
    const result = await this.database.query(sql, params);
    return { rows: result.rows, rowCount: result.rowCount ?? result.rows.length };
  }
  async connect() {
    return { query: (sql, params = []) => this.query(sql, params), release() {} };
  }
}

test('JSON parser failures retain stable 400 and 413 client error contracts', async (t) => {
  const repository = { async consumeAtomically() { return { allowed: true, remaining: 119, retryAfterSeconds: 1 }; } };
  const server = createApiServer({ repository, storage: null, env: { NODE_ENV: 'test' } });
  await new Promise((resolve, reject) => {
    server.listen(0, '127.0.0.1', resolve);
    server.once('error', reject);
  });
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const url = `http://127.0.0.1:${server.address().port}/v1/auth/device/refresh`;
  const headers = { 'content-type': 'application/json' };
  const malformed = await fetch(url, { method: 'POST', headers, body: '{' });
  assert.equal(malformed.status, 400);
  assert.equal((await malformed.json()).error, 'invalid_json');
  const oversized = await fetch(url, { method: 'POST', headers, body: ' '.repeat(1024 * 1024 + 1) });
  assert.equal(oversized.status, 413);
  assert.equal((await oversized.json()).error, 'payload_too_large');
});
function ownerToken(secret, claims) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const header = encode({ alg: 'HS256', typ: 'JWT' });
  const payload = encode(claims);
  const signature = createHmac('sha256', secret).update(header + '.' + payload).digest('base64url');
  return header + '.' + payload + '.' + signature;
}

test('serves every relative dashboard module imported by the browser entry point', async (t) => {
  const server = createApiServer({ repository: {}, storage: null, env: { NODE_ENV: 'test' } });
  server.listen(0, '127.0.0.1');
  await new Promise((resolve, reject) => {
    server.once('listening', resolve);
    server.once('error', reject);
  });
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));

  const appSource = await readFile(new URL('../../web/app.js', import.meta.url), 'utf8');
  const modulePaths = [...appSource.matchAll(/from\s+['"](\.\/src\/[^'"]+)['"]/g)]
    .map((match) => `/${match[1].slice(2)}`);
  assert.ok(modulePaths.length > 0, 'dashboard entry point should declare relative source modules');
  for (const path of new Set(modulePaths)) {
    const response = await fetch(`http://127.0.0.1:${server.address().port}${path}`);
    assert.equal(response.status, 200, `${path} should be available to the browser`);
    assert.match(response.headers.get('content-type') || '', /javascript/);
    assert.ok((await response.text()).length > 0);
  }
});

test('HTTP owner data-request API authenticates against PostgreSQL and atomically enqueues work', async (t) => {
  const database = new PGlite();
  t.after(async () => database.close());
  await database.exec(await readFile(new URL('../db/migrations/0001_devicecontrol_schema.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0002_durable_data_requests.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0003_validate_relations_and_queue_state.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0004_account_deletion_lock.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0005_device_android_version.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0006_rate_limit_expiry_index.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0007_privacy_retention_indexes.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0008_device_health_retention.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0009_account_collection_pause.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0010_upload_pause_generation_and_file_expiry.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0011_device_snapshot_metadata.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0012_device_sync_controls.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0013_fcm_device_tokens.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0014_notification_metadata_lifecycle.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0015_device_privacy_notice_receipts.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0016_account_member_credentials.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0017_device_asset_codes.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0018_notification_metadata_approval_policy.sql', import.meta.url), 'utf8'));
  for(const version of ['0001_devicecontrol_schema.sql','0002_durable_data_requests.sql','0003_validate_relations_and_queue_state.sql','0004_account_deletion_lock.sql','0005_device_android_version.sql','0006_rate_limit_expiry_index.sql','0007_privacy_retention_indexes.sql','0008_device_health_retention.sql','0009_account_collection_pause.sql','0010_upload_pause_generation_and_file_expiry.sql','0011_device_snapshot_metadata.sql','0012_device_sync_controls.sql','0013_fcm_device_tokens.sql','0014_notification_metadata_lifecycle.sql','0015_device_privacy_notice_receipts.sql','0016_account_member_credentials.sql','0017_device_asset_codes.sql','0018_notification_metadata_approval_policy.sql']){
    await database.query('INSERT INTO devicecontrol.schema_migrations(version,checksum) VALUES($1,$2) ON CONFLICT(version) DO NOTHING',[version,'0'.repeat(64)]);
  }
  const accountId = randomUUID();
  await database.query('INSERT INTO devicecontrol.accounts(id,name) VALUES($1,$2)', [accountId, 'API integration']);
  await database.query("INSERT INTO devicecontrol.account_members(account_id,user_id,role) VALUES($1,'owner-api-test','owner')", [accountId]);
  await database.query("INSERT INTO devicecontrol.account_members(account_id,user_id,role) VALUES($1,'admin-api-test','admin')", [accountId]);
  const pageCreatedAt = new Date('2026-11-28T00:00:00.000Z');
  const pageDeviceIds = [];
  for (let index = 1; index <= 3; index++) {
    const pageDeviceId = randomUUID();
    pageDeviceIds.push(pageDeviceId);
    await database.query('INSERT INTO devicecontrol.devices(id,account_id,installation_id,label,android_version,status,created_at) VALUES($1,$2,$3,$4,\'15\',\'active\',$5)', [
      pageDeviceId, accountId, randomUUID(), `Page device ${index}`, pageCreatedAt,
    ]);
  }

  const secret = 'integration-secret-with-more-than-thirty-two-characters';
  const now = Math.floor(Date.now() / 1000);
  const token = ownerToken(secret, {
    sub: 'owner-api-test', account_id: accountId, role: 'owner',
    iss: 'devicecontrol-test', aud: 'devicecontrol-api',
    iat: now, exp: now + 600, auth_time: now,
  });
  const repository = new DataRequestRepository(new EmbeddedPostgresPool(database));
  const deviceCredentials = await issueDeviceCredentials({ accountId, deviceId: pageDeviceIds[0], repository });
  const ownerPasswordHash = await hashOwnerPassword('owner-api-test-password');
  const pushEncryptionKey = Buffer.alloc(32, 9).toString('base64');
  const pushDispatches = [];
  const server = createApiServer({
    repository,
    storage: null,
    pushSender: { async sendSyncRequest(sealedToken, requestedAt) { pushDispatches.push({ token: openPushToken(sealedToken, pushEncryptionKey), requestedAt }); return { status: 'sent', messageId: 'test-message-id' }; } },
    env: {
      NODE_ENV: 'test', AUTH_JWT_SECRET: secret,
      AUTH_JWT_ISSUER: 'devicecontrol-test', AUTH_JWT_AUDIENCE: 'devicecontrol-api',
      AUTH_JWT_MAX_TTL_SECONDS: '900', DEVICE_CONSENT_VERSION: 'challenge-consent-v9',
      OWNER_GRANT_VERSION: 'owner-grant-v1',
      OWNER_USERNAME: 'owner-api-test', OWNER_USER_ID: 'owner-api-test',
      OWNER_ACCOUNT_ID: accountId, OWNER_PASSWORD_HASH: ownerPasswordHash,
      FCM_TOKEN_ENCRYPTION_KEY: pushEncryptionKey,
      DEVICE_PRIVACY_CONTROLLER_NAME:'Integration Company',DEVICE_PRIVACY_CONTACT:'privacy@example.invalid',
      DEVICE_DATA_PROCESSOR_NAME:'Integration Processor',DEVICE_DATA_REGION:'Test region',
      DEVICE_BACKUP_RETENTION:'7 days',DEVICE_AUDIT_RETENTION:'30 days',
    },
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const readiness = await fetch(`http://127.0.0.1:${server.address().port}/readyz`);
  assert.equal(readiness.status, 200);
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const address=server.address();
  assert.ok(address && typeof address==='object' && Number.isInteger(address.port) && address.port>0, JSON.stringify(address));
  const base = 'http://127.0.0.1:' + address.port + '/v1';
  const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
  const noApprovedNotification = await fetch(base + '/devices/me/notification-metadata', {
    method:'POST', headers:{authorization:'Bearer '+deviceCredentials.accessToken,'content-type':'application/json'},
    body:JSON.stringify({events:[{}]}),
  });
  assert.equal(noApprovedNotification.status,403);
  assert.deepEqual(await noApprovedNotification.json(),{error:'notification_app_not_approved'});

  const assetCodeUpdate = await fetch(base + `/owner/devices/${pageDeviceIds[0]}/asset-code`, {
    method:'PUT', headers, body:JSON.stringify({ assetCode:'mt-001' }),
  });
  assert.equal(assetCodeUpdate.status, 200);
  assert.deepEqual(await assetCodeUpdate.json(), { assetCode:'MT-001' });
  const duplicateAssetCode = await fetch(base + `/owner/devices/${pageDeviceIds[1]}/asset-code`, {
    method:'PUT', headers, body:JSON.stringify({ assetCode:'MT-001' }),
  });
  assert.equal(duplicateAssetCode.status, 409);
  const invalidAssetCode = await fetch(base + `/owner/devices/${pageDeviceIds[1]}/asset-code`, {
    method:'PUT', headers, body:JSON.stringify({ assetCode:'employee name' }),
  });
  assert.equal(invalidAssetCode.status, 422);
  const assetCodeList = await fetch(base + '/owner/devices?limit=100', { headers });
  assert.equal((await assetCodeList.json()).items.find((item) => item.id === pageDeviceIds[0]).assetCode, 'MT-001');

  const session = await fetch(base + '/owner/session', { headers });
  assert.equal(session.status, 200);
  assert.equal(session.headers.get('x-ratelimit-limit'), '120');
  assert.equal(session.headers.get('x-ratelimit-remaining'), '119');
  assert.deepEqual(await session.json(), { role: 'owner' });
  const provisionAdmin=await fetch(base+'/owner/members',{method:'POST',headers,body:JSON.stringify({username:'ops.admin',role:'admin',password:'admin-password-strong-2026'})});
  assert.equal(provisionAdmin.status,201);
  const provisionedAdmin=await provisionAdmin.json();
  assert.deepEqual(Object.keys(provisionedAdmin).sort(),['createdAt','role','updatedAt','userId','username']);
  assert.equal(provisionedAdmin.role,'admin');
  assert.equal(provisionedAdmin.username,'ops.admin');
  assert.equal('passwordHash' in provisionedAdmin,false);
  const provisionReader=await fetch(base+'/owner/members',{method:'POST',headers,body:JSON.stringify({username:'ops.reader',role:'reader',password:'reader-password-strong-2026'})});
  assert.equal(provisionReader.status,201);
  const provisionedReader=await provisionReader.json();
  const protectedOwnerUpdate=await fetch(base+'/owner/members',{method:'POST',headers,body:JSON.stringify({userId:'owner-api-test',username:'owner-renamed',role:'reader',password:'another-strong-password-2026'})});
  assert.equal(protectedOwnerUpdate.status,403);
  const duplicateUsername=await fetch(base+'/owner/members',{method:'POST',headers,body:JSON.stringify({username:'OPS.ADMIN',role:'reader',password:'another-strong-password-2026'})});
  assert.equal(duplicateUsername.status,409);
  const memberList=await fetch(base+'/owner/members',{headers});
  assert.equal(memberList.status,200);
  assert.deepEqual((await memberList.json()).items.filter(item=>item.username).map(item=>item.username).sort(),['ops.admin','ops.reader']);
  const memberLogin=await fetch(base+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'OPS.ADMIN',password:'admin-password-strong-2026'})});
  assert.equal(memberLogin.status,200);
  assert.equal((await memberLogin.json()).role,'admin');
  const memberCookies=memberLogin.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');
  const adminToken=decodeURIComponent(memberCookies.match(/(?:^|; )dc_session=([^;]+)/)[1]);
  const adminAssetCode = await fetch(base + `/owner/devices/${pageDeviceIds[2]}/asset-code`, {
    method:'PUT', headers:{authorization:'Bearer '+adminToken,'content-type':'application/json'},
    body:JSON.stringify({assetCode:'MT-003'}),
  });
  assert.equal(adminAssetCode.status,403);
  const adminSession = await fetch(base + '/owner/session', { headers: { authorization: 'Bearer ' + adminToken } });
  assert.equal(adminSession.status, 200);
  assert.deepEqual(await adminSession.json(), { role: 'admin' });
  const memberSession=await fetch(base+'/auth/session',{headers:{cookie:memberCookies}});
  assert.equal(memberSession.status,200);
  assert.deepEqual(await memberSession.json(),{authenticated:true,role:'admin'});
  const memberCannotManageMembers=await fetch(base+'/owner/members',{headers:{authorization:'Bearer '+adminToken}});
  assert.equal(memberCannotManageMembers.status,403);
  const readerLogin=await fetch(base+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'ops.reader',password:'reader-password-strong-2026'})});
  assert.equal(readerLogin.status,200);
  assert.equal((await readerLogin.json()).role,'reader');
  const readerCookies=readerLogin.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ');
  const updateReader=await fetch(base+'/owner/members',{method:'POST',headers,body:JSON.stringify({userId:provisionedReader.userId,username:'ops.reader.renamed',role:'reader',password:'reader-password-reset-2026'})});
  assert.equal(updateReader.status,200);
  const invalidatedReaderSession=await fetch(base+'/auth/session',{headers:{cookie:readerCookies}});
  assert.equal(invalidatedReaderSession.status,401,'changing a member password invalidates its previously issued JWT');
  const oldReaderPassword=await fetch(base+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'ops.reader.renamed',password:'reader-password-strong-2026'})});
  assert.equal(oldReaderPassword.status,401);
  const resetPasswordLogin=await fetch(base+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'ops.reader.renamed',password:'reader-password-reset-2026'})});
  assert.equal(resetPasswordLogin.status,200);
  assert.equal((await resetPasswordLogin.json()).role,'reader');
  const ownerRemoval=await fetch(base+'/owner/members/owner-api-test',{method:'DELETE',headers});
  assert.equal(ownerRemoval.status,403);
  const staleOwnerToken=ownerToken(secret,{sub:'owner-api-test',account_id:accountId,role:'owner',iss:'devicecontrol-test',aud:'devicecontrol-api',iat:now-600,exp:now+300,auth_time:now-600});
  const staleMemberList=await fetch(base+'/owner/members',{headers:{authorization:'Bearer '+staleOwnerToken}});
  assert.equal(staleMemberList.status,401);
  const adminMutation = await fetch(base + '/owner/data-requests', {
    method: 'POST', headers: { authorization: 'Bearer ' + adminToken, 'content-type': 'application/json' },
    body: JSON.stringify({ type: 'export', confirmation: 'I request an account data export.' }),
  });
  assert.equal(adminMutation.status, 403);
  const initialSettings = await fetch(base + '/owner/settings', { headers });
  assert.equal(initialSettings.status, 200);
  const initialPause = await initialSettings.json();
  assert.equal(initialPause.collectionPaused, false);
  assert.equal(initialPause.deletionRequested, false);
  assert.equal(initialPause.version, 0);
  const deviceHeaders = { authorization: 'Bearer ' + deviceCredentials.accessToken, 'content-type': 'application/json' };
  const initialDeviceCapabilities = await fetch(base + '/devices/me/capabilities', { headers: deviceHeaders });
  assert.equal(initialDeviceCapabilities.status, 200);
  assert.equal((await initialDeviceCapabilities.json()).accountPaused, false);
  const adminPause = await fetch(base + '/owner/settings/global-pause', {
    method: 'PUT', headers: { authorization: 'Bearer ' + adminToken, 'content-type': 'application/json' },
    body: JSON.stringify({ collectionPaused: true, expectedVersion: 0 }),
  });
  assert.equal(adminPause.status, 403);
  const revoked=await fetch(base+'/owner/members/'+encodeURIComponent(provisionedAdmin.userId),{method:'DELETE',headers});
  assert.equal(revoked.status,204);
  const revokedSession=await fetch(base+'/auth/session',{headers:{cookie:memberCookies}});
  assert.equal(revokedSession.status,401,'revoking account_members invalidates previously issued JWT sessions');
  const pausedSettings = await fetch(base + '/owner/settings/global-pause', {
    method: 'PUT', headers,
    body: JSON.stringify({ collectionPaused: true, expectedVersion: 0 }),
  });
  assert.equal(pausedSettings.status, 200);
  assert.equal((await pausedSettings.json()).version, 1);
  const deviceCapabilities = await fetch(base + '/devices/me/capabilities', { headers: deviceHeaders });
  assert.equal(deviceCapabilities.status, 200);
  assert.equal((await deviceCapabilities.json()).accountPaused, true);
  const pausedHeartbeat = await fetch(base + '/devices/me/heartbeat', {
    method: 'POST', headers: deviceHeaders,
    body: JSON.stringify({ requestId: randomUUID(), sequence: 1, observedAt: new Date().toISOString(), batteryPercent: 70, charging: false }),
  });
  assert.equal(pausedHeartbeat.status, 403);
  assert.equal((await pausedHeartbeat.json()).error, 'account_collection_paused');
  await repository.updateOwnerCapabilityGrant({ accountId, deviceId: pageDeviceIds[0], capability: 'device_health',
    update: { enabled: true, expectedVersion: 0, grantVersion: 'owner-grant-v1' }, userId: 'owner-api-test' });
  const pausedConsent = await fetch(base + '/devices/me/capabilities/device_health/consent', {
    method: 'PUT', headers: deviceHeaders,
    body: JSON.stringify({ enabled: true, expectedVersion: 0, consentVersion: 'challenge-consent-v9', osPermissionState: 'not_required', userActionAt: new Date().toISOString() }),
  });
  assert.equal(pausedConsent.status, 403);
  assert.equal((await pausedConsent.json()).error, 'account_collection_paused');
  const pausedEvents = await fetch(base + '/devices/me/events', {
    method: 'POST', headers: deviceHeaders,
    body: JSON.stringify({ events: [{ eventId: randomUUID(), sequence: 1, eventType: 'sync_succeeded', capability: 'device_health', occurredAt: new Date().toISOString(), metadata: {} }] }),
  });
  assert.equal(pausedEvents.status, 404, 'generic device events are outside the product API');
  const staleAuthToken = ownerToken(secret, { sub: 'owner-api-test', account_id: accountId, role: 'owner', iss: 'devicecontrol-test', aud: 'devicecontrol-api', iat: now - 600, exp: now + 300, auth_time: now - 600 });
  const staleAuthResume = await fetch(base + '/owner/settings/global-pause', {
    method: 'PUT', headers: { authorization: 'Bearer ' + staleAuthToken, 'content-type': 'application/json' },
    body: JSON.stringify({ collectionPaused: false, expectedVersion: 1 }),
  });
  assert.equal(staleAuthResume.status, 401);
  assert.equal((await staleAuthResume.json()).error, 'recent_authentication_required');
  const resumedSettings = await fetch(base + '/owner/settings/global-pause', {
    method: 'PUT', headers,
    body: JSON.stringify({ collectionPaused: false, expectedVersion: 1 }),
  });
  assert.equal(resumedSettings.status, 200);
  assert.equal((await resumedSettings.json()).collectionPaused, false);
  const stalePause = await fetch(base + '/owner/settings/global-pause', {
    method: 'PUT', headers,
    body: JSON.stringify({ collectionPaused: true, expectedVersion: 1 }),
  });
  assert.equal(stalePause.status, 409);

  const firstDevicePage = await fetch(base + '/owner/devices?limit=2', { headers });
  assert.equal(firstDevicePage.status, 200);
  const firstDevicePayload = await firstDevicePage.json();
  assert.equal(firstDevicePayload.items.length, 2);
  assert.equal(firstDevicePayload.items[0].androidVersion, '15');
  assert.equal(firstDevicePayload.items[0].androidSdk, null);
  assert.equal(firstDevicePayload.items[0].syncIntervalMinutes, 15);
  assert.equal('accountId' in firstDevicePayload.items[0], false);
  assert.equal('installationId' in firstDevicePayload.items[0], false);
  assert.equal(typeof firstDevicePayload.nextCursor, 'string');
  const secondDevicePage = await fetch(base + '/owner/devices?limit=2&cursor=' + encodeURIComponent(firstDevicePayload.nextCursor), { headers });
  assert.equal(secondDevicePage.status, 200);
  const secondDevicePayload = await secondDevicePage.json();
  assert.equal(secondDevicePayload.items.length, 1);
  assert.equal(secondDevicePayload.nextCursor, null);
  assert.equal(new Set([...firstDevicePayload.items, ...secondDevicePayload.items].map((device) => device.id)).size, 3);

  const invalidSyncInterval = await fetch(base + `/owner/devices/${pageDeviceIds[0]}/sync-settings`, {
    method:'PUT', headers, body:JSON.stringify({ intervalMinutes:20 }),
  });
  assert.equal(invalidSyncInterval.status, 422);
  const savedSyncInterval = await fetch(base + `/owner/devices/${pageDeviceIds[0]}/sync-settings`, {
    method:'PUT', headers, body:JSON.stringify({ intervalMinutes:30 }),
  });
  assert.equal(savedSyncInterval.status, 200);
  assert.equal((await savedSyncInterval.json()).syncIntervalMinutes, 30);
  const deviceSyncSettings = await fetch(base + '/devices/me/capabilities', { headers:deviceHeaders });
  assert.equal(deviceSyncSettings.status, 200);
  assert.equal((await deviceSyncSettings.json()).syncIntervalMinutes, 30);
  const pushTokenValue = 'test-firebase-registration-token-0123456789';
  const blockedPushToken = await fetch(base + '/devices/me/push-token', {
    method: 'POST', headers: deviceHeaders, body: JSON.stringify({ token: pushTokenValue }),
  });
  assert.equal(blockedPushToken.status, 403);
  assert.equal((await blockedPushToken.json()).error, 'privacy_notice_required');
  const pushNoticeAccepted = await fetch(base + '/devices/me/privacy-notice', {
    method: 'POST', headers: deviceHeaders,
    body: JSON.stringify({ version: 'privacy-notice-v3', acceptedAt: new Date().toISOString() }),
  });
  assert.equal(pushNoticeAccepted.status, 200);
  const pushConsent = await fetch(base + '/devices/me/capabilities/device_health/consent', {
    method:'PUT', headers:deviceHeaders,
    body:JSON.stringify({ enabled:true, expectedVersion:0, consentVersion:'challenge-consent-v9', osPermissionState:'not_required', userActionAt:new Date().toISOString() }),
  });
  assert.equal(pushConsent.status, 200, 'FCM registration is permitted only after an active capability has independent device consent');
  const pushTokenSaved = await fetch(base + '/devices/me/push-token', {
    method: 'POST', headers: deviceHeaders, body: JSON.stringify({ token: pushTokenValue }),
  });
  assert.equal(pushTokenSaved.status, 204);
  const encryptedPushToken = await database.query('SELECT token_ciphertext,token_iv,token_auth_tag FROM devicecontrol.device_push_tokens WHERE device_id=$1', [pageDeviceIds[0]]);
  assert.equal(encryptedPushToken.rowCount, 1);
  assert.notEqual(encryptedPushToken.rows[0].token_ciphertext, Buffer.from(pushTokenValue).toString('base64'));
  assert.equal(openPushToken({ ciphertext: encryptedPushToken.rows[0].token_ciphertext, iv: encryptedPushToken.rows[0].token_iv, authTag: encryptedPushToken.rows[0].token_auth_tag }, pushEncryptionKey), pushTokenValue);
  const invalidPushToken = await fetch(base + '/devices/me/push-token', {
    method: 'POST', headers: deviceHeaders, body: JSON.stringify({ token: 'short' }),
  });
  assert.equal(invalidPushToken.status, 422);
  const syncNow = await fetch(base + `/owner/devices/${pageDeviceIds[0]}/sync-now`, { method:'POST', headers });
  assert.equal(syncNow.status, 202);
  const syncNowPayload = await syncNow.json();
  assert.ok(syncNowPayload.syncRequestedAt);
  assert.equal(syncNowPayload.pushStatus, 'sent');
  assert.equal(pushDispatches.length, 1);
  assert.equal(pushDispatches[0].token, pushTokenValue);
  assert.equal(new Date(pushDispatches[0].requestedAt).toISOString(), syncNowPayload.syncRequestedAt);
  const queuedSync = await fetch(base + '/devices/me/capabilities', { headers:deviceHeaders });
  assert.ok((await queuedSync.json()).syncRequestedAt);

  const invalidRefresh = await fetch(base + '/auth/device/refresh', {
    method: 'POST', headers, body: JSON.stringify({ refreshToken: 'invalid', requestId: randomUUID() }),
  });
  assert.equal(invalidRefresh.status, 401);
  const refreshRequestId = randomUUID();
  const validRefresh = await fetch(base + '/auth/device/refresh', {
    method: 'POST', headers, body: JSON.stringify({ refreshToken: deviceCredentials.refreshToken, requestId: refreshRequestId }),
  });
  assert.equal(validRefresh.status, 200);
  const rotatedCredentials = await validRefresh.json();
  assert.ok(rotatedCredentials.refreshToken);
  const refreshAudit = await database.query("SELECT safe_metadata->>'request_id' AS request_id FROM devicecontrol.security_audit_events WHERE action='device.credentials.refreshed' AND target_id=$1", [pageDeviceIds[0]]);
  assert.equal(refreshAudit.rows[0]?.request_id, refreshRequestId);
  const unlinkResponse = await fetch(base + '/devices/me', {
    method: 'DELETE', headers: { authorization: 'Bearer ' + rotatedCredentials.accessToken },
  });
  assert.equal(unlinkResponse.status, 204);
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.device_push_tokens WHERE device_id=$1', [pageDeviceIds[0]])).rows[0].count, 0);
  const profileAfterUnlink = await fetch(base + '/devices/me', {
    headers: { authorization: 'Bearer ' + rotatedCredentials.accessToken },
  });
  assert.equal(profileAfterUnlink.status, 401);
  const unlinkedDevice = await database.query('SELECT status FROM devicecontrol.devices WHERE id=$1', [pageDeviceIds[0]]);
  assert.equal(unlinkedDevice.rows[0].status, 'revoked');
  const missingRefreshRequestId = await fetch(base + '/auth/device/refresh', {
    method: 'POST', headers, body: JSON.stringify({ refreshToken: 'invalid' }),
  });
  assert.equal(missingRefreshRequestId.status, 422);
  const invalidEnrollment = await fetch(base + '/enrollments/complete', {
    method: 'POST', headers,
    body: JSON.stringify({
      challenge: 'x'.repeat(32), installationId: randomUUID(),
      deviceInfo: { manufacturer: 'Test', model: 'Test', androidVersion: '15', androidSdk: 35, appVersion: '0.1.0' },
      consentVersion: 'device-consent-v1', approvalCode: '12345678',
    }),
  });
  assert.equal(invalidEnrollment.status, 404);
  const challengeResponse = await fetch(base + '/enrollments', {
    method: 'POST', headers, body: JSON.stringify({ label: 'Enrolled Android device' }),
  });
  assert.equal(challengeResponse.status, 404);
  /* The product uses direct owner-password device login, not challenge enrollment. */
  const enrolled = await fetch(base + '/enrollments/complete', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({}),
  });
  assert.equal(enrolled.status, 404);

  const unauthenticated = await fetch(base + '/owner/data-requests');
  assert.equal(unauthenticated.status, 401);

  const invalid = await fetch(base + '/owner/data-requests', {
    method: 'POST', headers,
    body: JSON.stringify({ type: 'delete', confirmation: 'yes' }),
  });
  assert.equal(invalid.status, 400);

  const legacyExport = await repository.createDataRequest({ accountId, userId: 'owner-api-test', type: 'export' });
  const exportDenied = await fetch(base + '/owner/data-requests', {
    method: 'POST', headers,
    body: JSON.stringify({ type: 'export', confirmation: 'I request an account data export.' }),
  });
  assert.equal(exportDenied.status, 400);

  const deletionMemberProvision = await fetch(base + '/owner/members', {
    method: 'POST', headers,
    body: JSON.stringify({ username: 'ops.deletion', role: 'reader', password: 'deletion-member-password-2026' }),
  });
  assert.equal(deletionMemberProvision.status, 201);
  const deletionMemberLogin = await fetch(base + '/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'ops.deletion', password: 'deletion-member-password-2026' }),
  });
  assert.equal(deletionMemberLogin.status, 200);
  const deletionMemberCookies = deletionMemberLogin.headers.getSetCookie().map(value => value.split(';')[0]).join('; ');
  assert.equal((await fetch(base + '/auth/session', { headers: { cookie: deletionMemberCookies } })).status, 200);

  const created = await fetch(base + '/owner/data-requests', {
    method: 'POST', headers,
    body: JSON.stringify({ type: 'delete', confirmation: 'I request account deletion.' }),
  });
  assert.equal(created.status, 202);
  const request = await created.json();
  assert.equal(request.status, 'pending');
  assert.equal(request.type, 'delete');

  const memberSessionAfterDeletionRequest = await fetch(base + '/auth/session', { headers: { cookie: deletionMemberCookies } });
  assert.equal(memberSessionAfterDeletionRequest.status, 401, 'pending account deletion invalidates existing admin/reader sessions');
  const adminSessionAfterDeletionRequest = await fetch(base + '/auth/session', { headers: { cookie: memberCookies } });
  assert.equal(adminSessionAfterDeletionRequest.status, 401, 'pending account deletion also invalidates an already-issued admin session');
  const memberLoginAfterDeletionRequest = await fetch(base + '/auth/login', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ username: 'ops.deletion', password: 'deletion-member-password-2026' }),
  });
  assert.equal(memberLoginAfterDeletionRequest.status, 401, 'pending account deletion blocks new member login');
  const ownerSettingsDuringDeletion = await fetch(base + '/owner/settings', { headers });
  assert.equal(ownerSettingsDuringDeletion.status, 200, 'owner session remains available to inspect deletion progress');
  assert.equal((await ownerSettingsDuringDeletion.json()).deletionRequested, true);

  const duplicate = await fetch(base + '/owner/data-requests', {
    method: 'POST', headers,
    body: JSON.stringify({ type: 'delete', confirmation: 'I request account deletion.' }),
  });
  assert.equal(duplicate.status, 200);
  assert.equal((await duplicate.json()).id, request.id);

  const list = await fetch(base + '/owner/data-requests?limit=20', { headers });
  assert.equal(list.status, 200);
  const page = await list.json();
  assert.equal(page.items[0].status, 'pending');
  assert.deepEqual(page.items.map((item) => item.type), ['delete']);
  assert.equal(page.nextCursor, null);
  const invalidCursor = await fetch(base + '/owner/data-requests?cursor=not-a-cursor', { headers });
  assert.equal(invalidCursor.status, 400);
  const status = await fetch(base + '/owner/data-requests/' + request.id, { headers });
  assert.equal(status.status, 200);
  assert.equal((await status.json()).status, 'pending');
  const hiddenExportStatus = await fetch(base + '/owner/data-requests/' + legacyExport.id, { headers });
  assert.equal(hiddenExportStatus.status, 404);
  const hiddenExportDownload = await fetch(base + '/owner/data-requests/' + legacyExport.id + '/export', { headers });
  assert.equal(hiddenExportDownload.status, 404, 'legacy export download stays disabled even when an old export request exists');

  const jobs = await database.query('SELECT count(*)::int AS count FROM devicecontrol.data_request_jobs WHERE data_request_id=$1', [request.id]);
  assert.equal(jobs.rows[0].count, 1);
});

test('HTTP device-health and notification metadata consent are gated; unrelated legacy collection routes remain disabled', async (t) => {
  const database = new PGlite();
  t.after(async () => database.close());
  await database.exec(await readFile(new URL('../db/migrations/0001_devicecontrol_schema.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0002_durable_data_requests.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0003_validate_relations_and_queue_state.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0004_account_deletion_lock.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0005_device_android_version.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0006_rate_limit_expiry_index.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0007_privacy_retention_indexes.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0008_device_health_retention.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0009_account_collection_pause.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0010_upload_pause_generation_and_file_expiry.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0011_device_snapshot_metadata.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0012_device_sync_controls.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0013_fcm_device_tokens.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0014_notification_metadata_lifecycle.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0015_device_privacy_notice_receipts.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0016_account_member_credentials.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0017_device_asset_codes.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0018_notification_metadata_approval_policy.sql', import.meta.url), 'utf8'));
  const accountId = randomUUID();
  const deviceId = randomUUID();
  const ownerId = 'owner-device-api';
  await database.query('INSERT INTO devicecontrol.accounts(id,name) VALUES($1,$2)', [accountId, 'Device API integration']);
  await database.query("INSERT INTO devicecontrol.account_members(account_id,user_id,role) VALUES($1,$2,'owner')", [accountId, ownerId]);
  await database.query("INSERT INTO devicecontrol.devices(id,account_id,installation_id,label,status) VALUES($1,$2,$3,'API test device','active')", [deviceId, accountId, randomUUID()]);
  const grantId = randomUUID();
  await database.query("INSERT INTO devicecontrol.capability_grants(id,device_id,capability,enabled,version,grant_version,granted_by_user_id) VALUES($1,$2,'device_health',true,1,'owner-grant-v1',$3)", [grantId, deviceId, ownerId]);
  await database.query("INSERT INTO devicecontrol.device_consent_receipts(device_id,capability,consent_version,enabled,state_version,os_permission_state,user_action_at,received_at) VALUES($1,'device_health','device-consent-v1',false,1,'not_required',now(),now())", [deviceId]);
  await database.query("INSERT INTO devicecontrol.capability_grants(id,device_id,capability,enabled,version,grant_version,granted_by_user_id) VALUES($1,$2,'installed_app_inventory',true,1,'owner-grant-v1',$3)", [randomUUID(), deviceId, ownerId]);
  await database.query("INSERT INTO devicecontrol.device_consent_receipts(device_id,capability,consent_version,enabled,state_version,os_permission_state,user_action_at,received_at) VALUES($1,'installed_app_inventory','device-consent-v1',false,1,'not_required',now(),now())", [deviceId]);
  await database.query("INSERT INTO devicecontrol.capability_grants(id,device_id,capability,enabled,version,grant_version,granted_by_user_id) VALUES($1,$2,'selected_notification_metadata',true,1,'owner-grant-v1',$3)", [randomUUID(), deviceId, ownerId]);
  await database.query("INSERT INTO devicecontrol.device_consent_receipts(device_id,capability,consent_version,enabled,state_version,os_permission_state,user_action_at,received_at) VALUES($1,'selected_notification_metadata','notification-metadata-v2',true,1,'granted',now(),now())", [deviceId]);
  await database.query("INSERT INTO devicecontrol.notification_app_allowlists(device_id,packages,version,grant_version) VALUES($1,jsonb_build_array($2::text),1,'notification-metadata-v2')", [deviceId, 'com.example.workportal']);
  const repository = new DataRequestRepository(new EmbeddedPostgresPool(database));
  const credentials = await issueDeviceCredentials({ accountId, deviceId, repository });
  const acceptedConsentVersion = 'device-health-v4';

  const secret = 'integration-secret-with-more-than-thirty-two-characters';
  const now = Math.floor(Date.now() / 1000);
  const token = ownerToken(secret, {
    sub: ownerId, account_id: accountId, role: 'owner',
    iss: 'devicecontrol-test', aud: 'devicecontrol-api',
    iat: now, exp: now + 600, auth_time: now,
  });
  const testEnv = { NODE_ENV: 'test', AUTH_JWT_SECRET: secret, AUTH_JWT_ISSUER: 'devicecontrol-test', AUTH_JWT_AUDIENCE: 'devicecontrol-api', AUTH_JWT_MAX_TTL_SECONDS: '900', DEVICE_CONSENT_VERSION: acceptedConsentVersion, OWNER_GRANT_VERSION: 'owner-grant-v1', DEVICE_PRIVACY_NOTICE_VERSION:'privacy-notice-v2', DEVICE_PRIVACY_CONTROLLER_NAME:'Integration Company', DEVICE_PRIVACY_CONTACT:'privacy@example.invalid', DEVICE_DATA_PROCESSOR_NAME:'Integration Processor', DEVICE_DATA_REGION:'Test region', DEVICE_BACKUP_RETENTION:'7 days', DEVICE_AUDIT_RETENTION:'30 days', DEVICE_NOTIFICATION_APPROVED_PACKAGES:'com.example.workportal,com.example.calendar' };
  const server = createApiServer({ repository, storage: null, env: testEnv });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const base = 'http://127.0.0.1:' + server.address().port + '/v1';
  const ownerHeaders = { authorization: 'Bearer ' + token, 'content-type': 'application/json' };
  const deviceHeaders = { authorization: 'Bearer ' + credentials.accessToken, 'content-type': 'application/json' };

  const noticeBeforeAcceptance=await fetch(base+'/devices/me/privacy-notice',{headers:deviceHeaders});
  assert.equal(noticeBeforeAcceptance.status,200);
  assert.deepEqual(await noticeBeforeAcceptance.json(),{requiredVersion:'privacy-notice-v2',acceptedVersion:null,acceptedAt:null,current:false});
  const notificationAllowlistRoute=await fetch(base+'/devices/me/notification-apps',{headers:deviceHeaders});
  assert.equal(notificationAllowlistRoute.status,200,'selected notification metadata route remains enabled');
  const ownerAllowlistBeforeUpdate=await fetch(base+'/owner/devices/'+deviceId+'/notification-apps',{headers:ownerHeaders});
  assert.equal(ownerAllowlistBeforeUpdate.status,200);
  assert.deepEqual((await ownerAllowlistBeforeUpdate.json()).packages,['com.example.workportal']);
  const ownerAllowlistUpdate=await fetch(base+'/owner/devices/'+deviceId+'/notification-apps',{
    method:'PUT',headers:ownerHeaders,body:JSON.stringify({packages:['com.example.workportal','com.example.calendar'],expectedVersion:1,grantVersion:'notification-metadata-v2'}),
  });
  assert.equal(ownerAllowlistUpdate.status,200);
  const ownerAllowlistUpdatePayload=await ownerAllowlistUpdate.json();
  assert.deepEqual(Object.keys(ownerAllowlistUpdatePayload).sort(),['enabled','grantVersion','packages','updatedAt','version']);
  assert.deepEqual(ownerAllowlistUpdatePayload.packages,['com.example.calendar','com.example.workportal']);
  assert.equal(ownerAllowlistUpdatePayload.enabled,true);
  assert.equal(ownerAllowlistUpdatePayload.version,2);
  assert.equal(ownerAllowlistUpdatePayload.grantVersion,'notification-metadata-v2');
  assert.equal('device_id' in ownerAllowlistUpdatePayload,false);
  const unapprovedPackageUpdate=await fetch(base+'/owner/devices/'+deviceId+'/notification-apps',{
    method:'PUT',headers:ownerHeaders,body:JSON.stringify({packages:['com.example.workportal','com.whatsapp'],expectedVersion:2,grantVersion:'notification-metadata-v2'}),
  });
  assert.equal(unapprovedPackageUpdate.status,422);
  const notificationEvent={eventId:randomUUID(),sequence:1,packageName:'com.example.workportal',appLabel:'Work Portal',category:'system',postedAt:new Date().toISOString(),notificationKeyHash:'a'.repeat(64),status:'active'};
  const notificationBeforeNotice=await fetch(base+'/devices/me/notification-metadata',{
    method:'POST',headers:deviceHeaders,body:JSON.stringify({events:[notificationEvent]}),
  });
  assert.equal(notificationBeforeNotice.status,403);
  assert.equal((await notificationBeforeNotice.json()).error,'privacy_notice_required');

  const ownerCapabilitiesResponse = await fetch(base + '/owner/devices/' + deviceId + '/capabilities', { headers: ownerHeaders });
  assert.equal(ownerCapabilitiesResponse.status, 200);
  const ownerCapabilities = await ownerCapabilitiesResponse.json();
  assert.equal(ownerCapabilities.accountPaused, false);
  assert.equal(ownerCapabilities.acceptedGrantVersion, 'owner-grant-v1');
  assert.deepEqual(ownerCapabilities.items.map((item) => item.capability), ['device_health', 'selected_notification_metadata']);
  await database.query('UPDATE devicecontrol.accounts SET collection_paused_at=now() WHERE id=$1', [accountId]);
  const pausedOwnerCapabilitiesResponse = await fetch(base + '/owner/devices/' + deviceId + '/capabilities', { headers: ownerHeaders });
  assert.equal((await pausedOwnerCapabilitiesResponse.json()).accountPaused, true, 'owner capability read model exposes global pause state');
  await database.query('UPDATE devicecontrol.accounts SET collection_paused_at=NULL WHERE id=$1', [accountId]);
  const ownerHealthGrant = ownerCapabilities.items.find((item) => item.capability === 'device_health');
  assert.equal(ownerHealthGrant.enabled, true);
  assert.equal(ownerHealthGrant.consentEnabled, false);
  assert.equal(ownerHealthGrant.acceptedConsentVersion, acceptedConsentVersion);
  assert.equal(ownerCapabilities.items.find((item) => item.capability === 'selected_notification_metadata').acceptedConsentVersion, 'notification-metadata-v2');

  let stateResponse = await fetch(base + '/devices/me/capabilities', { headers: deviceHeaders });
  assert.equal(stateResponse.status, 200);
  const initialCapabilityState = await stateResponse.json();
  assert.equal(initialCapabilityState.acceptedConsentVersion, acceptedConsentVersion);
  assert.equal(initialCapabilityState.acceptedNotificationConsentVersion, 'notification-metadata-v2');
  assert.deepEqual(initialCapabilityState.approvedNotificationPackages,['com.example.calendar','com.example.workportal']);
  assert.deepEqual(initialCapabilityState.items.map((item) => item.capability), ['device_health', 'selected_notification_metadata']);
  let health = initialCapabilityState.items.find((item) => item.capability === 'device_health');
  assert.equal(health.enabled, false);
  assert.equal(health.ownerGrantEnabled, true);
  assert.equal(health.acceptedConsentVersion, acceptedConsentVersion, 'device capability item exposes the version Android checks before transmit');
  assert.equal(initialCapabilityState.items.find((item) => item.capability === 'selected_notification_metadata').acceptedConsentVersion, 'notification-metadata-v2');

  const missingPermissionState = await fetch(base + '/devices/me/capabilities/device_health/consent', {
    method: 'PUT', headers: deviceHeaders,
    body: JSON.stringify({ enabled: true, expectedVersion: health.version, consentVersion: acceptedConsentVersion, userActionAt: new Date().toISOString() }),
  });
  assert.equal(missingPermissionState.status, 422);
  assert.equal((await missingPermissionState.json()).error, 'invalid_consent');
  const blankConsentVersion = await fetch(base + '/devices/me/capabilities/device_health/consent', {
    method: 'PUT', headers: deviceHeaders,
    body: JSON.stringify({ enabled: true, expectedVersion: health.version, consentVersion: '   ', osPermissionState: 'not_required', userActionAt: new Date().toISOString() }),
  });
  assert.equal(blankConsentVersion.status, 422);
  assert.equal((await blankConsentVersion.json()).error, 'invalid_consent');
  const nonCanonicalConsentTimestamp = await fetch(base + '/devices/me/capabilities/device_health/consent', {
    method: 'PUT', headers: deviceHeaders,
    body: JSON.stringify({ enabled: true, expectedVersion: health.version, consentVersion: acceptedConsentVersion, osPermissionState: 'not_required', userActionAt: new Date().toISOString().replace('Z', '+00:00') }),
  });
  assert.equal(nonCanonicalConsentTimestamp.status, 422);
  assert.equal((await nonCanonicalConsentTimestamp.json()).error, 'invalid_consent');
  const extraConsentField = await fetch(base + '/devices/me/capabilities/device_health/consent', {
    method: 'PUT', headers: deviceHeaders,
    body: JSON.stringify({ enabled: true, expectedVersion: health.version, consentVersion: acceptedConsentVersion, osPermissionState: 'not_required', userActionAt: new Date().toISOString(), location: 'unexpected' }),
  });
  assert.equal(extraConsentField.status, 422);
  assert.equal((await extraConsentField.json()).error, 'invalid_consent');

  const consent = await fetch(base + '/devices/me/capabilities/device_health/consent', {
    method: 'PUT', headers: deviceHeaders,
    body: JSON.stringify({ enabled: true, expectedVersion: health.version, consentVersion: acceptedConsentVersion, osPermissionState: 'not_required', userActionAt: new Date().toISOString() }),
  });
  assert.equal(consent.status,403);
  assert.equal((await consent.json()).error,'privacy_notice_required');

  const blockedBeforeNotice=await fetch(base+'/devices/me/heartbeat',{
    method:'POST',headers:deviceHeaders,
    body:JSON.stringify({requestId:randomUUID(),sequence:1,observedAt:new Date().toISOString()}),
  });
  assert.equal(blockedBeforeNotice.status,403);
  assert.equal((await blockedBeforeNotice.json()).error,'privacy_notice_required');
  const wrongNoticeVersion=await fetch(base+'/devices/me/privacy-notice',{
    method:'POST',headers:deviceHeaders,
    body:JSON.stringify({version:'privacy-notice-v0',acceptedAt:new Date().toISOString()}),
  });
  assert.equal(wrongNoticeVersion.status,409);
  const acceptedAt=new Date(Date.now()-1000).toISOString();
  const acceptedNotice=await fetch(base+'/devices/me/privacy-notice',{
    method:'POST',headers:deviceHeaders,body:JSON.stringify({version:'privacy-notice-v2',acceptedAt}),
  });
  assert.equal(acceptedNotice.status,200);
  const consentAfterNotice=await fetch(base+'/devices/me/capabilities/device_health/consent', {
    method:'PUT',headers:deviceHeaders,
    body:JSON.stringify({enabled:true,expectedVersion:health.version,consentVersion:acceptedConsentVersion,osPermissionState:'not_required',userActionAt:new Date().toISOString()}),
  });
  assert.equal(consentAfterNotice.status,200);
  const currentDeviceCapabilitiesResponse=await fetch(base+'/devices/me/capabilities',{headers:deviceHeaders});
  const currentDeviceCapabilities=await currentDeviceCapabilitiesResponse.json();
  const currentHealthCapability=currentDeviceCapabilities.items.find((item)=>item.capability==='device_health');
  const currentNotificationCapability=currentDeviceCapabilities.items.find((item)=>item.capability==='selected_notification_metadata');
  assert.equal(currentHealthCapability.enabled,true);
  assert.equal(currentHealthCapability.acceptedConsentVersion,acceptedConsentVersion);
  assert.equal(currentHealthCapability.consentCurrent,true);
  assert.equal(currentHealthCapability.privacyNoticeCurrent,true);
  assert.equal(currentNotificationCapability.enabled,true);
  assert.equal(currentNotificationCapability.acceptedConsentVersion,'notification-metadata-v2');
  const acceptedOwnerGrantVersion=testEnv.OWNER_GRANT_VERSION??'owner-grant-v1';
  testEnv.OWNER_GRANT_VERSION='owner-grant-v2';
  const staleGrantCapabilitiesResponse=await fetch(base+'/devices/me/capabilities',{headers:deviceHeaders});
  const staleGrantCapabilities=await staleGrantCapabilitiesResponse.json();
  const staleGrantNotification=staleGrantCapabilities.items.find((item)=>item.capability==='selected_notification_metadata');
  assert.equal(staleGrantNotification.enabled,false);
  assert.equal(staleGrantNotification.state,'expired');
  const staleOwnerGrantCapabilitiesResponse=await fetch(base+'/owner/devices/'+deviceId+'/capabilities',{headers:ownerHeaders});
  const staleOwnerGrantCapabilities=await staleOwnerGrantCapabilitiesResponse.json();
  const staleOwnerGrantNotification=staleOwnerGrantCapabilities.items.find((item)=>item.capability==='selected_notification_metadata');
  assert.equal(staleOwnerGrantNotification.enabled,false,'dashboard must expose stale owner grants as needing regrant');
  assert.equal(staleOwnerGrantNotification.state,'expired');
  const staleOwnerGrantNotificationPost=await fetch(base+'/devices/me/notification-metadata',{
    method:'POST',headers:deviceHeaders,body:JSON.stringify({events:[notificationEvent]}),
  });
  assert.equal(staleOwnerGrantNotificationPost.status,403,'notification ingestion rejects an owner-grant disclosure version that is no longer accepted');
  assert.equal((await staleOwnerGrantNotificationPost.json()).error,'notification_capability_disabled');
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.notification_metadata_events WHERE device_id=$1',[deviceId])).rows[0].count,0);
  testEnv.OWNER_GRANT_VERSION=acceptedOwnerGrantVersion;
  await database.query("UPDATE devicecontrol.device_consent_receipts SET consent_version='notification-metadata-v0' WHERE device_id=$1 AND capability='selected_notification_metadata'",[deviceId]);
  const staleNotificationConsentPost=await fetch(base+'/devices/me/notification-metadata',{
    method:'POST',headers:deviceHeaders,body:JSON.stringify({events:[notificationEvent]}),
  });
  assert.equal(staleNotificationConsentPost.status,403,'notification ingestion rejects a stale notification-consent disclosure version');
  assert.equal((await staleNotificationConsentPost.json()).error,'notification_capability_disabled');
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.notification_metadata_events WHERE device_id=$1',[deviceId])).rows[0].count,0);
  await database.query("UPDATE devicecontrol.device_consent_receipts SET consent_version='notification-metadata-v2' WHERE device_id=$1 AND capability='selected_notification_metadata'",[deviceId]);
  testEnv.DEVICE_CONSENT_VERSION = 'device-health-v5';
  const rotatedCapabilitiesResponse = await fetch(base + '/owner/devices/' + deviceId + '/capabilities', { headers: ownerHeaders });
  const rotatedCapabilities = await rotatedCapabilitiesResponse.json();
  const staleHealthConsent = rotatedCapabilities.items.find((item) => item.capability === 'device_health');
  assert.equal(staleHealthConsent.consentEnabled, true, 'historical receipt remains recorded after disclosure rotation');
  assert.equal(staleHealthConsent.consentVersion, acceptedConsentVersion);
  assert.equal(staleHealthConsent.acceptedConsentVersion, 'device-health-v5');
  assert.equal(staleHealthConsent.consentCurrent, false);
  assert.equal(staleHealthConsent.privacyNoticeCurrent, true);
  assert.equal(staleHealthConsent.state, 'expired');
  const rotatedDeviceCapabilitiesResponse = await fetch(base + '/devices/me/capabilities', { headers: deviceHeaders });
  assert.equal(rotatedDeviceCapabilitiesResponse.status, 200);
  const rotatedDeviceCapabilities = await rotatedDeviceCapabilitiesResponse.json();
  const staleDeviceHealth = rotatedDeviceCapabilities.items.find((item) => item.capability === 'device_health');
  assert.equal(staleDeviceHealth.consentVersion, acceptedConsentVersion);
  assert.equal(rotatedDeviceCapabilities.acceptedConsentVersion, 'device-health-v5');
  assert.equal(staleDeviceHealth.acceptedConsentVersion, 'device-health-v5');
  assert.equal(staleDeviceHealth.enabled, false, 'a stale device-health receipt is not an effective capability');
  assert.equal(staleDeviceHealth.state, 'expired');
  const staleConsentHeartbeat = await fetch(base + '/devices/me/heartbeat', {
    method: 'POST', headers: deviceHeaders,
    body: JSON.stringify({ requestId: randomUUID(), sequence: 1, observedAt: new Date().toISOString() }),
  });
  assert.equal(staleConsentHeartbeat.status, 403, 'server rejects health data after the accepted consent version rotates');
  assert.equal((await staleConsentHeartbeat.json()).error, 'capability_disabled');
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.device_snapshots WHERE device_id=$1', [deviceId])).rows[0].count, 0);
  testEnv.DEVICE_CONSENT_VERSION = acceptedConsentVersion;
  testEnv.DEVICE_PRIVACY_NOTICE_VERSION = 'privacy-notice-v3';
  const staleNoticeOwnerResponse = await fetch(base + '/owner/devices/' + deviceId + '/capabilities', { headers: ownerHeaders });
  const staleNoticeOwner = await staleNoticeOwnerResponse.json();
  const staleNoticeOwnerHealth = staleNoticeOwner.items.find((item) => item.capability === 'device_health');
  assert.equal(staleNoticeOwnerHealth.privacyNoticeCurrent, false);
  assert.equal(staleNoticeOwnerHealth.state, 'expired');
  const staleNoticeDeviceResponse = await fetch(base + '/devices/me/capabilities', { headers: deviceHeaders });
  const staleNoticeDevice = await staleNoticeDeviceResponse.json();
  const staleNoticeDeviceHealth = staleNoticeDevice.items.find((item) => item.capability === 'device_health');
  assert.equal(staleNoticeDeviceHealth.enabled, false);
  assert.equal(staleNoticeDeviceHealth.state, 'expired');
  assert.equal(staleNoticeDeviceHealth.privacyNoticeCurrent, false);
  const staleNoticeHeartbeat = await fetch(base + '/devices/me/heartbeat', {
    method: 'POST', headers: deviceHeaders,
    body: JSON.stringify({ requestId: randomUUID(), sequence: 1, observedAt: new Date().toISOString() }),
  });
  assert.equal(staleNoticeHeartbeat.status, 403);
  assert.equal((await staleNoticeHeartbeat.json()).error, 'privacy_notice_required');
  testEnv.DEVICE_PRIVACY_NOTICE_VERSION = 'privacy-notice-v3';
  const upgradedNotice=await fetch(base+'/devices/me/privacy-notice',{
    method:'POST',headers:deviceHeaders,body:JSON.stringify({version:'privacy-notice-v3',acceptedAt:new Date().toISOString()}),
  });
  assert.equal(upgradedNotice.status,200);
  const acceptedNoticePayload=await upgradedNotice.json();
  assert.equal(acceptedNoticePayload.version,'privacy-notice-v3');
  assert.equal(acceptedNoticePayload.unchanged,false);
  const acceptedNoticeRead=await fetch(base+'/devices/me/privacy-notice',{headers:deviceHeaders});
  assert.equal(acceptedNoticeRead.status,200);
  assert.equal((await acceptedNoticeRead.json()).current,true);
  const repeatedNotice=await fetch(base+'/devices/me/privacy-notice',{
    method:'POST',headers:deviceHeaders,body:JSON.stringify({version:'privacy-notice-v3',acceptedAt:new Date(Date.parse(acceptedAt)+60000).toISOString()}),
  });
  assert.equal(repeatedNotice.status,200);
  assert.equal((await repeatedNotice.json()).unchanged,true);
  assert.equal((await database.query("SELECT count(*)::int AS count FROM devicecontrol.security_audit_events WHERE account_id=$1 AND action='device.privacy_notice.accepted'",[accountId])).rows[0].count,2);
  const notificationAfterNotice=await fetch(base+'/devices/me/notification-metadata',{
    method:'POST',headers:deviceHeaders,body:JSON.stringify({events:[notificationEvent]}),
  });
  const notificationAfterNoticePayload=await notificationAfterNotice.json();
  assert.equal(notificationAfterNotice.status,202,JSON.stringify(notificationAfterNoticePayload));
  assert.equal(notificationAfterNoticePayload.accepted,1);
  const ownerNotificationHistory=await fetch(base+'/owner/devices/'+deviceId+'/notification-metadata?limit=25',{headers:ownerHeaders});
  assert.equal(ownerNotificationHistory.status,200);
  const ownerNotificationHistoryPayload=await ownerNotificationHistory.json();
  assert.equal(ownerNotificationHistoryPayload.items.length,1);
  assert.equal(ownerNotificationHistoryPayload.items[0].packageName,'com.example.workportal');
  assert.equal(ownerNotificationHistoryPayload.items[0].appLabel,'Work Portal');
  assert.equal('title' in ownerNotificationHistoryPayload.items[0],false);
  assert.equal('body' in ownerNotificationHistoryPayload.items[0],false);
  assert.equal(ownerNotificationHistoryPayload.nextCursor,null);
  const ownerNotificationApps=await fetch(base+'/owner/devices/'+deviceId+'/notification-apps',{headers:ownerHeaders});
  const ownerNotificationAppsPayload=await ownerNotificationApps.json();
  assert.equal(ownerNotificationApps.status,200);
  assert.equal(ownerNotificationAppsPayload.eventCount,1);
  assert.ok(ownerNotificationAppsPayload.lastNotificationAt);
  const deviceNotificationApps=await fetch(base+'/devices/me/notification-apps',{headers:deviceHeaders});
  const deviceNotificationAppsPayload=await deviceNotificationApps.json();
  assert.equal(deviceNotificationApps.status,200);
  assert.equal(deviceNotificationAppsPayload.eventCount,1);
  const assertNotificationHistoryDenied=async(label)=>{
    const response=await fetch(base+'/owner/devices/'+deviceId+'/notification-metadata',{headers:ownerHeaders});
    assert.equal(response.status,403,`${label} must block owner history reads`);
    assert.deepEqual(await response.json(),{error:'notification_capability_disabled'});
  };
  const assertNotificationSummaryHidden=async(label)=>{
    for(const [path,headers] of [
      ['/owner/devices/'+deviceId+'/notification-apps',ownerHeaders],
      ['/devices/me/notification-apps',deviceHeaders],
    ]){
      const response=await fetch(base+path,{headers});
      const payload=await response.json();
      assert.equal(response.status,200,`${label} keeps the allowlist configuration readable for regrant`);
      assert.equal('eventCount' in payload,false,`${label} must hide event counts`);
      assert.equal('lastNotificationAt' in payload,false,`${label} must hide event timestamps`);
      assert.deepEqual([...payload.packages].sort(),['com.example.calendar','com.example.workportal']);
    }
  };
  await database.query("UPDATE devicecontrol.capability_grants SET enabled=false WHERE device_id=$1 AND capability='selected_notification_metadata'",[deviceId]);
  await assertNotificationHistoryDenied('revoked owner grant');
  await assertNotificationSummaryHidden('revoked owner grant');
  await database.query("UPDATE devicecontrol.capability_grants SET enabled=true WHERE device_id=$1 AND capability='selected_notification_metadata'",[deviceId]);
  await database.query("UPDATE devicecontrol.device_consent_receipts SET enabled=false WHERE device_id=$1 AND capability='selected_notification_metadata'",[deviceId]);
  await assertNotificationHistoryDenied('revoked device consent');
  await assertNotificationSummaryHidden('revoked device consent');
  await database.query("UPDATE devicecontrol.device_consent_receipts SET enabled=true WHERE device_id=$1 AND capability='selected_notification_metadata'",[deviceId]);
  await database.query("UPDATE devicecontrol.device_consent_receipts SET os_permission_state='denied' WHERE device_id=$1 AND capability='selected_notification_metadata'",[deviceId]);
  await assertNotificationHistoryDenied('revoked Android notification permission');
  await assertNotificationSummaryHidden('revoked Android notification permission');
  await database.query("UPDATE devicecontrol.device_consent_receipts SET os_permission_state='granted' WHERE device_id=$1 AND capability='selected_notification_metadata'",[deviceId]);
  await database.query("UPDATE devicecontrol.devices SET privacy_notice_version='privacy-notice-v1' WHERE id=$1",[deviceId]);
  await assertNotificationHistoryDenied('stale device privacy notice');
  await assertNotificationSummaryHidden('stale device privacy notice');
  const staleNoticeCapabilitiesResponse=await fetch(base+'/devices/me/capabilities',{headers:deviceHeaders});
  const staleNoticeCapabilities=await staleNoticeCapabilitiesResponse.json();
  const staleNoticeNotification=staleNoticeCapabilities.items.find((item)=>item.capability==='selected_notification_metadata');
  assert.equal(staleNoticeNotification.enabled,false);
  assert.equal(staleNoticeNotification.state,'expired');
  await database.query("UPDATE devicecontrol.devices SET privacy_notice_version='privacy-notice-v3',privacy_notice_accepted_at=now()+interval '10 minutes' WHERE id=$1",[deviceId]);
  await assertNotificationHistoryDenied('future-dated device privacy notice receipt');
  await assertNotificationSummaryHidden('future-dated device privacy notice receipt');
  const futureNoticeCapabilitiesResponse=await fetch(base+'/devices/me/capabilities',{headers:deviceHeaders});
  const futureNoticeCapabilities=await futureNoticeCapabilitiesResponse.json();
  const futureNoticeNotification=futureNoticeCapabilities.items.find((item)=>item.capability==='selected_notification_metadata');
  assert.equal(futureNoticeNotification.enabled,false);
  assert.equal(futureNoticeNotification.state,'expired');
  await database.query("UPDATE devicecontrol.devices SET privacy_notice_accepted_at=now() WHERE id=$1",[deviceId]);
  await database.query('UPDATE devicecontrol.accounts SET collection_paused_at=now() WHERE id=$1',[accountId]);
  await assertNotificationHistoryDenied('account-wide collection pause');
  await assertNotificationSummaryHidden('account-wide collection pause');
  await database.query('UPDATE devicecontrol.accounts SET collection_paused_at=NULL WHERE id=$1',[accountId]);
  const deleteOwnerNotificationHistory=await fetch(base+'/owner/devices/'+deviceId+'/notification-metadata',{method:'DELETE',headers:ownerHeaders});
  assert.equal(deleteOwnerNotificationHistory.status,200);
  assert.deepEqual(await deleteOwnerNotificationHistory.json(),{status:'deleted',deletedCount:1});
  const emptyOwnerNotificationHistory=await fetch(base+'/owner/devices/'+deviceId+'/notification-metadata',{headers:ownerHeaders});
  assert.equal(emptyOwnerNotificationHistory.status,200);
  assert.deepEqual((await emptyOwnerNotificationHistory.json()).items,[]);

  const outOfScopeHealthFields = await fetch(base + '/devices/me/heartbeat', {
    method: 'POST', headers: deviceHeaders,
    body: JSON.stringify({ requestId: randomUUID(), sequence: 1, observedAt: new Date().toISOString(), networkTransport: 'unknown', appHealth: 'unknown' }),
  });
  assert.equal(outOfScopeHealthFields.status, 422, 'network transport and app-health telemetry are outside the approved device-health contract');

  const invalidMetadataHeartbeat = await fetch(base + '/devices/me/heartbeat', {
    method: 'POST', headers: deviceHeaders,
    body: JSON.stringify({ requestId: randomUUID(), sequence: 1, observedAt: new Date().toISOString(), deviceInfo: { manufacturer: 'Test', model: 'Bad', androidVersion: '15', androidSdk: 25, appVersion: '0.1.0' } }),
  });
  assert.equal(invalidMetadataHeartbeat.status, 422);

  const heartbeat = await fetch(base + '/devices/me/heartbeat', {
    method: 'POST', headers: deviceHeaders,
    body: JSON.stringify({ requestId: randomUUID(), sequence: 1, observedAt: new Date().toISOString(), batteryPercent: 70, charging: false, deviceInfo: { manufacturer: 'Google', model: 'Pixel 9', androidVersion: '15', androidSdk: 35, appVersion: '1.0.0' } }),
  });
  assert.equal(heartbeat.status, 202);

  const changedMetadata = { manufacturer: 'Samsung', model: 'Galaxy S26', androidVersion: '16', androidSdk: 36, appVersion: '1.1.0' };
  const changedHeartbeat = await fetch(base + '/devices/me/heartbeat', {
    method: 'POST', headers: deviceHeaders,
    body: JSON.stringify({ requestId: randomUUID(), sequence: 2, observedAt: new Date().toISOString(), batteryPercent: 69, charging: true, deviceInfo: changedMetadata }),
  });
  assert.equal(changedHeartbeat.status, 202);
  const omittedMetadataHeartbeat = await fetch(base + '/devices/me/heartbeat', {
    method: 'POST', headers: deviceHeaders,
    body: JSON.stringify({ requestId: randomUUID(), sequence: 3, observedAt: new Date().toISOString(), batteryPercent: 68, charging: false }),
  });
  assert.equal(omittedMetadataHeartbeat.status, 202);
  await database.query(`INSERT INTO devicecontrol.device_snapshots(id,device_id,request_id,sequence,observed_at,received_at,battery_percent,charging,network_transport,app_health)
    VALUES($1,$2,$3,90,now()-interval '31 days',now()-interval '31 days',10,false,'unknown','unknown')`, [randomUUID(), deviceId, randomUUID()]);

  const ownerDevices = await fetch(base + '/owner/devices?limit=100', { headers: ownerHeaders });
  assert.equal(ownerDevices.status, 200);
  const ownerDevice = (await ownerDevices.json()).items.find((item) => item.id === deviceId);
  assert.equal(ownerDevice.batteryPercent, 68);
  assert.equal(ownerDevice.charging, false);
  assert.equal(ownerDevice.manufacturer, 'Samsung');
  assert.equal(ownerDevice.model, 'Galaxy S26');
  assert.ok(ownerDevice.batteryObservedAt);
  const batteryHistory = await fetch(base + '/owner/devices/' + deviceId + '/battery-history?limit=24', { headers: ownerHeaders });
  assert.equal(batteryHistory.status, 200);
  const historyPayload = await batteryHistory.json();
  assert.equal(historyPayload.items.length, 3);
  assert.equal(historyPayload.items[0].sequence, 3);
  assert.equal(historyPayload.items[0].batteryPercent, 68);
  assert.equal(historyPayload.items[0].charging, false);
  assert.equal(historyPayload.items[0].manufacturer, 'Samsung');
  assert.equal(historyPayload.items[0].model, 'Galaxy S26');
  assert.equal(historyPayload.items[0].androidVersion, '16');
  assert.equal(historyPayload.items[0].androidSdk, 36);
  assert.equal(historyPayload.items[0].appVersion, '1.1.0');
  assert.equal(historyPayload.items[1].manufacturer, 'Samsung');
  assert.equal(historyPayload.items[1].model, 'Galaxy S26');
  assert.equal(historyPayload.items[2].manufacturer, 'Google');
  assert.equal(historyPayload.items[2].model, 'Pixel 9');
  assert.equal(historyPayload.items.some((item) => item.sequence === 90), false, 'history excludes snapshots older than 30 days');
  const foreignBatteryHistory = await fetch(base + '/owner/devices/' + randomUUID() + '/battery-history', { headers: ownerHeaders });
  assert.equal(foreignBatteryHistory.status, 404);

  const event = await fetch(base + '/devices/me/events', {
    method: 'POST', headers: deviceHeaders,
    body: JSON.stringify({ events: [{ eventId: randomUUID(), sequence: 1, eventType: 'sync_succeeded', capability: 'device_health', occurredAt: new Date().toISOString(), metadata: {} }] }),
  });
  assert.equal(event.status, 404);

  const appsConsent = await fetch(base + '/devices/me/capabilities/installed_app_inventory/consent', {
    method: 'PUT', headers: deviceHeaders,
    body: JSON.stringify({ enabled: true, expectedVersion: 1, consentVersion: acceptedConsentVersion, osPermissionState: 'not_required', userActionAt: new Date().toISOString() }),
  });
  assert.equal(appsConsent.status, 404);
  const appsSnapshot = (sequence) => ({
    snapshotId: randomUUID(), sequence, capturedAt: new Date().toISOString(),
    packages: [{ packageName: 'com.example.visible', label: 'Visible app', versionName: '1.2.3', versionCode: 123, systemApp: false }],
  });
  const appsIngest = await fetch(base + '/devices/me/installed-apps', {
    method: 'POST', headers: deviceHeaders, body: JSON.stringify(appsSnapshot(1)),
  });
  assert.equal(appsIngest.status, 404);
  const installedApps = await fetch(base + '/owner/devices/' + deviceId + '/installed-apps', { headers: ownerHeaders });
  assert.equal(installedApps.status, 404);
  const revokeApps = await fetch(base + '/owner/devices/' + deviceId + '/capabilities/installed_app_inventory', {
    method: 'PUT', headers: ownerHeaders,
    body: JSON.stringify({ enabled: false, expectedVersion: 1, grantVersion: 'owner-grant-v1' }),
  });
  assert.equal(revokeApps.status, 404);
  const blockedApps = await fetch(base + '/devices/me/installed-apps', {
    method: 'POST', headers: deviceHeaders, body: JSON.stringify(appsSnapshot(2)),
  });
  assert.equal(blockedApps.status, 404);

  const revoke = await fetch(base + '/owner/devices/' + deviceId + '/capabilities/device_health', {
    method: 'PUT', headers: ownerHeaders,
    body: JSON.stringify({ enabled: false, expectedVersion: 1, grantVersion: 'owner-grant-v1' }),
  });
  assert.equal(revoke.status, 200);

  stateResponse = await fetch(base + '/devices/me/capabilities', { headers: deviceHeaders });
  health = (await stateResponse.json()).items.find((item) => item.capability === 'device_health');
  assert.equal(health.enabled, false);
  assert.equal(health.deviceConsentEnabled, false);
  assert.equal(health.state, 'revoked');
  const ownerGrantMissing = await fetch(base + '/devices/me/capabilities/device_health/consent', {
    method: 'PUT', headers: deviceHeaders,
    body: JSON.stringify({ enabled: true, expectedVersion: health.version, consentVersion: acceptedConsentVersion, osPermissionState: 'not_required', userActionAt: new Date().toISOString() }),
  });
  assert.equal(ownerGrantMissing.status, 403);
  const staleConsent = await fetch(base + '/devices/me/capabilities/device_health/consent', {
    method: 'PUT', headers: deviceHeaders,
    body: JSON.stringify({ enabled: true, expectedVersion: 0, consentVersion: acceptedConsentVersion, osPermissionState: 'not_required', userActionAt: new Date().toISOString() }),
  });
  assert.equal(staleConsent.status, 409);
  const staleOwnerGrant = await fetch(base + '/owner/devices/' + deviceId + '/capabilities/device_health', {
    method: 'PUT', headers: ownerHeaders,
    body: JSON.stringify({ enabled: true, expectedVersion: 1, grantVersion: 'owner-grant-v1' }),
  });
  assert.equal(staleOwnerGrant.status, 409);

  const blockedHeartbeat = await fetch(base + '/devices/me/heartbeat', {
    method: 'POST', headers: deviceHeaders,
    body: JSON.stringify({ requestId: randomUUID(), sequence: 2, observedAt: new Date().toISOString(), batteryPercent: 69, charging: false }),
  });
  assert.equal(blockedHeartbeat.status, 403);
  const blockedEvent = await fetch(base + '/devices/me/events', {
    method: 'POST', headers: deviceHeaders,
    body: JSON.stringify({ events: [{ eventId: randomUUID(), sequence: 2, eventType: 'sync_succeeded', capability: 'device_health', occurredAt: new Date().toISOString(), metadata: {} }] }),
  });
  assert.equal(blockedEvent.status, 404);
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.device_snapshots WHERE device_id=$1', [deviceId])).rows[0].count, 4);
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.device_events WHERE device_id=$1', [deviceId])).rows[0].count, 0);
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.installed_app_records WHERE package_name=$1', ['com.example.visible'])).rows[0].count, 0);

  const fileId = randomUUID();
  await database.query(`INSERT INTO devicecontrol.user_files(id,account_id,device_id,object_key,object_version_id,display_name,mime_type,size_bytes,sha256,scan_status,scanner_version,scanned_at,created_at)
    VALUES($1,$2,$3,'device-files/verified','object-version-1','receipt.pdf','application/pdf',8,$4,'clean','ClamAV 1.4',now(),now())`,
    [fileId, accountId, deviceId, 'd'.repeat(64)]);
  const files = await fetch(base + '/owner/devices/' + deviceId + '/files', { headers: ownerHeaders });
  assert.equal(files.status, 404);
  const download = await fetch(base + '/owner/devices/' + deviceId + '/files/' + fileId + '/download', { headers: ownerHeaders });
  assert.equal(download.status, 404);
  const deletion = await fetch(base + '/owner/devices/' + deviceId + '/files/' + fileId, { method: 'DELETE', headers: ownerHeaders });
  assert.equal(deletion.status, 404);
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.user_files WHERE id=$1', [fileId])).rows[0].count, 1);
});

test.skip('legacy file deletion HTTP endpoint remains disabled; storage cleanup is worker-only', async (t) => {
  const database = new PGlite();
  t.after(async () => database.close());
  await database.exec(await readFile(new URL('../db/migrations/0001_devicecontrol_schema.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0002_durable_data_requests.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0003_validate_relations_and_queue_state.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0004_account_deletion_lock.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0005_device_android_version.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0006_rate_limit_expiry_index.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0007_privacy_retention_indexes.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0008_device_health_retention.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0009_account_collection_pause.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0010_upload_pause_generation_and_file_expiry.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0011_device_snapshot_metadata.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0012_device_sync_controls.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0013_fcm_device_tokens.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0014_notification_metadata_lifecycle.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0015_device_privacy_notice_receipts.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0016_account_member_credentials.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0017_device_asset_codes.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('../db/migrations/0018_notification_metadata_approval_policy.sql', import.meta.url), 'utf8'));
  const accountId = randomUUID();
  const deviceId = randomUUID();
  const fileId = randomUUID();
  const unknownExpiryFileId = randomUUID();
  const ownerId = 'owner-file-delete';
  const grantId = randomUUID();
  await database.query('INSERT INTO devicecontrol.accounts(id,name) VALUES($1,$2)', [accountId, 'File delete test']);
  await database.query("INSERT INTO devicecontrol.account_members(account_id,user_id,role) VALUES($1,$2,'owner')", [accountId, ownerId]);
  await database.query("INSERT INTO devicecontrol.devices(id,account_id,installation_id,label,status) VALUES($1,$2,$3,'File test device','active')", [deviceId, accountId, randomUUID()]);
  await database.query("INSERT INTO devicecontrol.capability_grants(id,device_id,capability,enabled,version,grant_version,granted_by_user_id) VALUES($1,$2,'user_selected_files',true,1,'owner-grant-v1',$3)", [grantId, deviceId, ownerId]);
  await database.query("INSERT INTO devicecontrol.device_consent_receipts(device_id,capability,consent_version,enabled,state_version,os_permission_state,user_action_at,received_at) VALUES($1,'user_selected_files','device-consent-v1',true,1,'not_required',now(),now())", [deviceId]);
  await database.query(`INSERT INTO devicecontrol.user_files(id,account_id,device_id,object_key,object_version_id,display_name,mime_type,size_bytes,sha256,upload_url_expires_at,scan_status,scanner_version,scanned_at,created_at)
    VALUES($1,$2,$3,'device-files/http-delete','version-1','receipt.png','image/png',10,$4,now()+interval '5 minutes','clean','ClamAV 1.4',now(),now())`, [fileId, accountId, deviceId, 'a'.repeat(64)]);
  await database.query(`INSERT INTO devicecontrol.upload_intents(id,account_id,device_id,capability_grant_id,expected_grant_version,expected_consent_version,object_key,method,expected_size,expected_mime,expected_sha256,display_name,selection_source,expires_at,created_at,consumed_at)
    VALUES($1,$2,$3,$4,1,'device-consent-v1','device-files/http-delete','PUT',10,'image/png',$5,'receipt.png','android_document_picker',now()+interval '5 minutes',now(),now())`, [fileId, accountId, deviceId, grantId, 'a'.repeat(64)]);
  await database.query(`INSERT INTO devicecontrol.user_files(id,account_id,device_id,object_key,object_version_id,display_name,mime_type,size_bytes,sha256,scan_status,scanner_version,scanned_at,created_at)
    VALUES($1,$2,$3,'device-files/legacy-unknown','legacy-version','legacy.txt','text/plain',4,$4,'clean','ClamAV 1.4',now(),now())`, [unknownExpiryFileId, accountId, deviceId, 'b'.repeat(64)]);

  const secret = 'integration-secret-with-more-than-thirty-two-characters';
  const now = Math.floor(Date.now() / 1000);
  const token = ownerToken(secret, { sub: ownerId, account_id: accountId, role: 'owner', iss: 'devicecontrol-test', aud: 'devicecontrol-api', iat: now, exp: now + 600, auth_time: now });
  const repository = new DataRequestRepository(new EmbeddedPostgresPool(database));
  let objectDeletions = 0;
  let quarantineDeletions = 0;
  let failQuarantine = false;
  const storage = { async deleteObjectKey() { objectDeletions++; }, async deleteQuarantineObjects() { quarantineDeletions++; if(failQuarantine)throw new Error('quarantine unavailable'); } };
  const server = createApiServer({ repository, storage, env: { NODE_ENV: 'test', AUTH_JWT_SECRET: secret, AUTH_JWT_ISSUER: 'devicecontrol-test', AUTH_JWT_AUDIENCE: 'devicecontrol-api', AUTH_JWT_MAX_TTL_SECONDS: '900' } });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve())));
  const url = `http://127.0.0.1:${server.address().port}/v1/owner/devices/${deviceId}/files/${fileId}`;
  const headers = { authorization: 'Bearer ' + token };
  const unknownExpiry = await fetch(`http://127.0.0.1:${server.address().port}/v1/owner/devices/${deviceId}/files/${unknownExpiryFileId}`, { method: 'DELETE', headers });
  assert.equal(unknownExpiry.status, 409);
  assert.equal((await unknownExpiry.json()).error, 'upload_url_expiry_unknown');
  assert.equal(objectDeletions, 0);
  const blocked = await fetch(url, { method: 'DELETE', headers });
  assert.equal(blocked.status, 409);
  assert.equal((await blocked.json()).error, 'upload_url_still_valid');
  assert.equal(objectDeletions, 0);
  assert.equal((await database.query('SELECT deleted_at FROM devicecontrol.user_files WHERE id=$1', [fileId])).rows[0].deleted_at, null);

  await database.query("UPDATE devicecontrol.upload_intents SET expires_at=now()-interval '2 minutes' WHERE id=$1", [fileId]);
  await database.query("UPDATE devicecontrol.user_files SET upload_url_expires_at=now()-interval '2 minutes' WHERE id=$1", [fileId]);
  failQuarantine=true;
  const failedCleanup = await fetch(url, { method: 'DELETE', headers });
  assert.equal(failedCleanup.status, 500);
  assert.equal((await database.query('SELECT deleted_at FROM devicecontrol.user_files WHERE id=$1', [fileId])).rows[0].deleted_at, null);
  failQuarantine=false;
  const allowed = await fetch(url, { method: 'DELETE', headers });
  assert.equal(allowed.status, 204);
  assert.equal(objectDeletions, 2);
  assert.equal(quarantineDeletions, 2);
  assert.ok((await database.query('SELECT deleted_at FROM devicecontrol.user_files WHERE id=$1', [fileId])).rows[0].deleted_at);
});

test.skip('legacy upload-intent HTTP endpoint remains disabled for this product', async (t) => {
  const database = new PGlite();
  t.after(async () => database.close());
  for (const migration of ['0001_devicecontrol_schema.sql','0002_durable_data_requests.sql','0003_validate_relations_and_queue_state.sql','0004_account_deletion_lock.sql','0005_device_android_version.sql','0006_rate_limit_expiry_index.sql','0007_privacy_retention_indexes.sql','0008_device_health_retention.sql','0009_account_collection_pause.sql','0010_upload_pause_generation_and_file_expiry.sql','0011_device_snapshot_metadata.sql','0012_device_sync_controls.sql','0013_fcm_device_tokens.sql','0014_notification_metadata_lifecycle.sql','0015_device_privacy_notice_receipts.sql','0016_account_member_credentials.sql','0017_device_asset_codes.sql','0018_notification_metadata_approval_policy.sql']) {
    await database.exec(await readFile(new URL('../db/migrations/' + migration, import.meta.url), 'utf8'));
  }
  const accountId=randomUUID();
  const deviceId=randomUUID();
  const ownerId='owner-upload-limit';
  const grantId=randomUUID();
  await database.query('INSERT INTO devicecontrol.accounts(id,name) VALUES($1,$2)',[accountId,'Upload limit test']);
  await database.query("INSERT INTO devicecontrol.account_members(account_id,user_id,role) VALUES($1,$2,'owner')",[accountId,ownerId]);
  await database.query("INSERT INTO devicecontrol.devices(id,account_id,installation_id,label,status) VALUES($1,$2,$3,'Upload limit device','active')",[deviceId,accountId,randomUUID()]);
  await database.query("INSERT INTO devicecontrol.capability_grants(id,device_id,capability,enabled,version,grant_version,granted_by_user_id) VALUES($1,$2,'user_selected_files',true,1,'owner-grant-v1',$3)",[grantId,deviceId,ownerId]);
  await database.query("INSERT INTO devicecontrol.device_consent_receipts(device_id,capability,consent_version,enabled,state_version,os_permission_state,user_action_at,received_at) VALUES($1,'user_selected_files','device-consent-v1',true,1,'not_required',now(),now())",[deviceId]);
  const repository=new DataRequestRepository(new EmbeddedPostgresPool(database));
  const credentials=await issueDeviceCredentials({accountId,deviceId,repository});
  let signedCalls=0;
  const storage={config:{maxBytes:512},async createSignedUpload(){signedCalls++;throw new Error('must not sign oversized upload');}};
  const server=createApiServer({repository,storage,env:{NODE_ENV:'test',OBJECT_STORAGE_ENDPOINT:'https://uploads.example.test',ALLOWED_UPLOAD_ORIGINS:'https://uploads.example.test'}});
  await new Promise((resolve)=>server.listen(0,'127.0.0.1',resolve));
  t.after(()=>new Promise((resolve,reject)=>server.close((error)=>error?reject(error):resolve())));
  const response=await fetch(`http://127.0.0.1:${server.address().port}/v1/devices/me/files/intents`,{
    method:'POST',headers:{authorization:'Bearer '+credentials.accessToken,'content-type':'application/json'},
    body:JSON.stringify({displayName:'oversized.pdf',mimeType:'application/pdf',sizeBytes:1024,sha256:'a'.repeat(64),selectionSource:'android_document_picker'}),
  });
  assert.equal(response.status,413);
  assert.equal((await response.json()).error,'file_size_not_allowed');
  assert.equal(signedCalls,0);
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.upload_intents WHERE account_id=$1',[accountId])).rows[0].count,0);
});

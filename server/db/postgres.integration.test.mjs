import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { PGlite } from '@electric-sql/pglite';
import { DataRequestRepository } from './data-request-repository.mjs';
import { createEnrollmentChallenge, redeemEnrollmentChallenge } from '../core/enrollment-challenges.mjs';
import { ingestDeviceEvent } from '../core/event-ingestion.mjs';
import { processOneDataRequest, processExpiredUploadIntentCleanup } from '../worker/data-request-worker.mjs';
import { issueDeviceCredentials, hashOpaqueToken } from '../core/device-credentials.mjs';
import { hashOwnerPassword } from '../http/owner-password-auth.mjs';

const migration1 = await readFile(new URL('./migrations/0001_devicecontrol_schema.sql', import.meta.url), 'utf8');
const migration2 = await readFile(new URL('./migrations/0002_durable_data_requests.sql', import.meta.url), 'utf8');
const migration3 = await readFile(new URL('./migrations/0003_validate_relations_and_queue_state.sql', import.meta.url), 'utf8');
const migration4 = await readFile(new URL('./migrations/0004_account_deletion_lock.sql', import.meta.url), 'utf8');
const migration5 = await readFile(new URL('./migrations/0005_device_android_version.sql', import.meta.url), 'utf8');
const migration6 = await readFile(new URL('./migrations/0006_rate_limit_expiry_index.sql', import.meta.url), 'utf8');
const migration7 = await readFile(new URL('./migrations/0007_privacy_retention_indexes.sql', import.meta.url), 'utf8');
const migration8 = await readFile(new URL('./migrations/0008_device_health_retention.sql', import.meta.url), 'utf8');
const migration9 = await readFile(new URL('./migrations/0009_account_collection_pause.sql', import.meta.url), 'utf8');
const migration10 = await readFile(new URL('./migrations/0010_upload_pause_generation_and_file_expiry.sql', import.meta.url), 'utf8');
const migration11 = await readFile(new URL('./migrations/0011_device_snapshot_metadata.sql', import.meta.url), 'utf8');
const migration12 = await readFile(new URL('./migrations/0012_device_sync_controls.sql', import.meta.url), 'utf8');
const migration13 = await readFile(new URL('./migrations/0013_fcm_device_tokens.sql', import.meta.url), 'utf8');
const migration14 = await readFile(new URL('./migrations/0014_notification_metadata_lifecycle.sql', import.meta.url), 'utf8');
const migration15 = await readFile(new URL('./migrations/0015_device_privacy_notice_receipts.sql', import.meta.url), 'utf8');
const migration16 = await readFile(new URL('./migrations/0016_account_member_credentials.sql', import.meta.url), 'utf8');
const migration17 = await readFile(new URL('./migrations/0017_device_asset_codes.sql', import.meta.url), 'utf8');
const migration18 = await readFile(new URL('./migrations/0018_notification_metadata_approval_policy.sql', import.meta.url), 'utf8');

class EmbeddedPostgresPool {
  constructor(database) { this.database = database; }
  async query(sql, params = []) {
    const result = await this.database.query(sql, params);
    return { rows: result.rows, rowCount: result.rowCount ?? result.rows.length };
  }
  async connect() {
    return {
      query: (sql, params = []) => this.query(sql, params),
      release() {},
    };
  }
}

async function fixture(t) {
  const database = new PGlite();
  t.after(async () => database.close());
  await database.exec(migration1);
  await database.exec(migration2);
  await database.exec(migration3);
  await database.exec(migration4);
  await database.exec(migration5);
  await database.exec(migration6);
  await database.exec(migration7);
  await database.exec(migration8);
  await database.exec(migration9);
  await database.exec(migration10);
  await database.exec(migration11);
  await database.exec(migration12);
  await database.exec(migration13);
  await database.exec(migration14);
  await database.exec(migration15);
  await database.exec(migration16);
  await database.exec(migration17);
  await database.exec(migration18);
  // Every migration is intentionally repeatable and checksum-stable.
  await database.exec(migration1);
  await database.exec(migration2);
  await database.exec(migration3);
  await database.exec(migration4);
  await database.exec(migration5);
  await database.exec(migration6);
  await database.exec(migration7);
  await database.exec(migration8);
  await database.exec(migration9);
  await database.exec(migration10);
  await database.exec(migration11);
  await database.exec(migration12);
  await database.exec(migration13);
  await database.exec(migration14);
  await database.exec(migration15);
  await database.exec(migration16);
  await database.exec(migration17);
  await database.exec(migration18);
  return { database, repository: new DataRequestRepository(new EmbeddedPostgresPool(database)) };
}

async function seedAccount(database, { withFile = false, withPrivacyNotice = false } = {}) {
  const accountId = randomUUID();
  const ownerId = 'integration-owner';
  const deviceId = randomUUID();
  const familyId = randomUUID();
  const fileId = randomUUID();
  await database.query('INSERT INTO devicecontrol.accounts(id,name) VALUES($1,$2)', [accountId, 'Integration account']);
  await database.query("INSERT INTO devicecontrol.account_members(account_id,user_id,role) VALUES($1,$2,'owner')", [accountId, ownerId]);
  await database.query("INSERT INTO devicecontrol.devices(id,account_id,installation_id,label,manufacturer,model,android_version,android_sdk,app_version,status) VALUES($1,$2,$3,'Test device','Test','Model','15',35,'0.1.0','active')", [deviceId, accountId, randomUUID()]);
  await database.query("INSERT INTO devicecontrol.capability_grants(id,device_id,capability,enabled,version,grant_version,granted_by_user_id) VALUES($1,$2,'user_selected_files',true,1,'owner-grant-v1',$3)", [randomUUID(), deviceId, ownerId]);
  await database.query("INSERT INTO devicecontrol.device_consent_receipts(device_id,capability,consent_version,enabled,state_version,os_permission_state,user_action_at,received_at) VALUES($1,'user_selected_files','device-consent-v1',true,1,'not_required',now(),now())", [deviceId]);
  await database.query("INSERT INTO devicecontrol.capability_grants(id,device_id,capability,enabled,version,grant_version,granted_by_user_id) VALUES($1,$2,'device_health',true,1,'owner-grant-v1',$3)", [randomUUID(), deviceId, ownerId]);
  await database.query("INSERT INTO devicecontrol.device_consent_receipts(device_id,capability,consent_version,enabled,state_version,os_permission_state,user_action_at,received_at) VALUES($1,'device_health','device-consent-v1',true,1,'not_required',now(),now())", [deviceId]);
  if(withPrivacyNotice)await database.query("UPDATE devicecontrol.devices SET privacy_notice_version='privacy-notice-v3',privacy_notice_accepted_at=now() WHERE id=$1",[deviceId]);
  if (withFile) {
    const grant = (await database.query("SELECT id FROM devicecontrol.capability_grants WHERE device_id=$1 AND capability='user_selected_files'", [deviceId])).rows[0];
    await database.query("INSERT INTO devicecontrol.upload_intents(id,account_id,device_id,capability_grant_id,expected_grant_version,expected_consent_version,object_key,method,expected_size,expected_mime,expected_sha256,display_name,selection_source,expires_at,created_at) VALUES($1,$2,$3,$4,1,'device-consent-v1','device-files/pending','PUT',10,'image/png',$5,'pending.png','android_document_picker',now()+interval '10 minutes',now())",
      [randomUUID(), accountId, deviceId, grant.id, 'a'.repeat(64)]);
    await database.query("INSERT INTO devicecontrol.user_files(id,account_id,device_id,object_key,object_version_id,display_name,mime_type,size_bytes,sha256,upload_url_expires_at,scan_status,scanner_version,scanned_at,created_at) VALUES($1,$2,$3,'device-files/existing','version-1','existing.png','image/png',10,$4,now()-interval '2 minutes','clean','ClamAV 1.4',now(),now())",
      [fileId, accountId, deviceId, 'b'.repeat(64)]);
  }
  return { accountId, ownerId, deviceId, familyId, fileId };
}

test('one synthetic organization account can independently register and page a ten-device fleet with unique asset codes', async (t) => {
  const { database, repository } = await fixture(t);
  const ids = await seedAccount(database);
  await database.query('UPDATE devicecontrol.devices SET asset_code=$2 WHERE id=$1', [ids.deviceId, 'MT-001']);
  for (let index = 2; index <= 10; index++) {
    await database.query(
      "INSERT INTO devicecontrol.devices(id,account_id,installation_id,label,manufacturer,model,android_version,android_sdk,app_version,status,asset_code) VALUES($1,$2,$3,$4,'Synthetic','Android fleet','15',35,'0.1.0','active',$5)",
      [randomUUID(), ids.accountId, randomUUID(), `Synthetic device ${index}`, `MT-${String(index).padStart(3, '0')}`],
    );
  }
  const page = await repository.listOwnedDevices({ accountId: ids.accountId, limit: 10 });
  assert.equal(page.items.length, 10);
  assert.ok(page.nextCursor, 'a full page exposes an opaque cursor; the following request determines that the fleet is complete');
  assert.equal(new Set(page.items.map((device) => device.assetCode)).size, 10);
  assert.ok(page.items.every((device) => device.status === 'active' && device.assetCode?.startsWith('MT-')));
  const end = await repository.listOwnedDevices({ accountId: ids.accountId, limit: 10, cursor: page.nextCursor });
  assert.equal(end.items.length, 0);
  assert.equal(end.nextCursor, null);
  const otherAccount = await seedAccount(database);
  const isolated = await repository.listOwnedDevices({ accountId: otherAccount.accountId, limit: 10 });
  assert.equal(isolated.items.length, 1);
  assert.equal(isolated.items[0].id, otherAccount.deviceId);
});

test('device asset codes are unique per account, owner-only, account-scoped and audited', async (t) => {
  const { database, repository } = await fixture(t);
  const first = await seedAccount(database);
  const second = await seedAccount(database);
  const otherDeviceId = randomUUID();
  await database.query("INSERT INTO devicecontrol.devices(id,account_id,installation_id,label,status) VALUES($1,$2,$3,'Second device','active')", [otherDeviceId, first.accountId, randomUUID()]);

  const assigned = await repository.updateDeviceAssetCodeAtomically({
    accountId: first.accountId, deviceId: first.deviceId, assetCode: 'MT-001', userId: first.ownerId,
  });
  assert.deepEqual(assigned, { status: 'updated', assetCode: 'MT-001' });
  assert.equal((await repository.findOwnedDevice({ accountId: first.accountId, deviceId: first.deviceId })).assetCode, 'MT-001');

  const duplicate = await repository.updateDeviceAssetCodeAtomically({
    accountId: first.accountId, deviceId: otherDeviceId, assetCode: 'MT-001', userId: first.ownerId,
  });
  assert.equal(duplicate.status, 'conflict');

  const crossAccount = await repository.updateDeviceAssetCodeAtomically({
    accountId: second.accountId, deviceId: second.deviceId, assetCode: 'MT-001', userId: second.ownerId,
  });
  assert.equal(crossAccount.status, 'updated');

  await database.query("INSERT INTO devicecontrol.account_members(account_id,user_id,role) VALUES($1,'asset-admin','admin')", [first.accountId]);
  const admin = await repository.updateDeviceAssetCodeAtomically({
    accountId: first.accountId, deviceId: otherDeviceId, assetCode: 'MT-002', userId: 'asset-admin',
  });
  assert.equal(admin.status, 'forbidden');
  const crossTenant = await repository.updateDeviceAssetCodeAtomically({
    accountId: second.accountId, deviceId: first.deviceId, assetCode: 'MT-003', userId: second.ownerId,
  });
  assert.equal(crossTenant.status, 'not_found');

  const audit = await database.query("SELECT action,safe_metadata FROM devicecontrol.security_audit_events WHERE account_id=$1 AND action='device.asset_code.updated'", [first.accountId]);
  assert.equal(audit.rows.length, 1);
  assert.equal(audit.rows[0].safe_metadata.asset_code, 'MT-001');
});

test('notification summary takes shared locks in revocation order before reading event aggregates', async () => {
  const statements=[];
  const fakePool={async connect(){return {
    async query(sql){
      statements.push(sql);
      if(sql==='BEGIN'||sql==='COMMIT'||sql==='ROLLBACK')return {rows:[],rowCount:0};
      if(sql.includes('FROM devicecontrol.accounts'))return {rows:[{status:'active',deleted_at:null,deletion_requested_at:null,collection_paused_at:null}],rowCount:1};
      if(sql.includes('FROM devicecontrol.devices'))return {rows:[{status:'active',privacy_notice_version:'privacy-notice-v3',privacy_notice_accepted_at:'2026-11-28T00:00:00.000Z'}],rowCount:1};
      if(sql.includes('FROM devicecontrol.capability_grants'))return {rows:[{enabled:true,grant_version:'owner-grant-v1'}],rowCount:1};
      if(sql.includes('FROM devicecontrol.device_consent_receipts'))return {rows:[{enabled:true,consent_version:'notification-metadata-v2',os_permission_state:'granted'}],rowCount:1};
      if(sql.includes('FROM devicecontrol.notification_app_allowlists'))return {rows:[{packages:['com.example.workportal'],version:1,grant_version:'notification-metadata-v2',updated_at:null}],rowCount:1};
      if(sql.includes('SELECT (SELECT max(e.received_at)'))return {rows:[{last_notification_at:'2026-11-28T00:00:00.000Z',event_count:3}],rowCount:1};
      throw new Error(`Unexpected SQL in lock-order test: ${sql}`);
    },
    release(){},
  };}};
  const repository=new DataRequestRepository(fakePool);
  const result=await repository.getNotificationAppAllowlist({accountId:randomUUID(),deviceId:randomUUID()});
  assert.equal(result.eventCount,3);
  const locks=statements.filter((sql)=>sql.includes('FOR SHARE'));
  assert.equal(locks.length,5);
  assert.match(locks[0],/FROM devicecontrol\.accounts/);
  assert.match(locks[1],/FROM devicecontrol\.devices/);
  assert.match(locks[2],/FROM devicecontrol\.capability_grants/);
  assert.match(locks[3],/FROM devicecontrol\.device_consent_receipts/);
  assert.match(locks[4],/FROM devicecontrol\.notification_app_allowlists/);
  const aggregateIndex=statements.findIndex((sql)=>sql.includes('SELECT (SELECT max(e.received_at)'));
  assert.ok(aggregateIndex>statements.indexOf(locks[4]),'event counts/timestamps are queried only after all revocation locks are held');
});

test('embedded PostgreSQL engine applies all eighteen migrations repeatedly and enforces relational constraints', async (t) => {
  const { database } = await fixture(t);
  const ids = await seedAccount(database);
  const result = await database.query('SELECT current_schema() AS schema, count(*)::int AS table_count FROM information_schema.tables WHERE table_schema=$1', ['devicecontrol']);
  assert.equal(result.rows[0].schema, 'public');
  assert.ok(result.rows[0].table_count >= 25);
  await assert.rejects(database.query(
    "INSERT INTO devicecontrol.data_request_jobs(id,data_request_id,account_id,job_type) VALUES($1,$2,$3,'export')",
    [randomUUID(), randomUUID(), ids.accountId],
  ));
});

test('migrations 0014-0018 recover from partially pre-existing DDL and remain repeatable', async (t) => {
  const database = new PGlite();
  t.after(async () => database.close());
  for (const migration of [migration1, migration2, migration3, migration4, migration5, migration6, migration7, migration8, migration9, migration10, migration11, migration12, migration13]) {
    await database.exec(migration);
  }

  // Simulate a retry after some DDL from each migration already exists.
  await database.exec("ALTER TABLE devicecontrol.notification_metadata_events ADD COLUMN app_label varchar(80) NOT NULL DEFAULT 'برنامه ناشناس', ADD COLUMN notification_key_hash char(64), ADD COLUMN status text; CREATE UNIQUE INDEX notification_metadata_key_idx ON devicecontrol.notification_metadata_events(device_id, notification_key_hash) WHERE notification_key_hash IS NOT NULL;");
  await database.exec('ALTER TABLE devicecontrol.devices ADD COLUMN privacy_notice_version text;');
  await database.exec('CREATE UNIQUE INDEX account_members_account_user_role_uq ON devicecontrol.account_members(account_id,user_id,role);');
  const ids = await seedAccount(database);
  await database.query("INSERT INTO devicecontrol.notification_metadata_events(id,device_id,event_id,sequence,package_name,category,posted_at,received_at,status) VALUES($1,$2,$3,1,'com.example.app','message',now(),now(),'removed')", [randomUUID(), ids.deviceId, randomUUID()]);
  await database.query("INSERT INTO devicecontrol.notification_metadata_events(id,device_id,event_id,sequence,package_name,category,posted_at,received_at,status) VALUES($1,$2,$3,2,'com.example.app','message',now(),now(),NULL)", [randomUUID(), ids.deviceId, randomUUID()]);

  await database.exec("ALTER TABLE devicecontrol.devices ADD COLUMN asset_code varchar(32); CREATE UNIQUE INDEX devices_account_asset_code_uq ON devicecontrol.devices(account_id,asset_code) WHERE asset_code IS NOT NULL;");
  for (const migration of [migration14, migration15, migration16, migration17, migration18, migration14, migration15, migration16, migration17, migration18]) await database.exec(migration);
  const columns = await database.query("SELECT table_name,column_name FROM information_schema.columns WHERE table_schema='devicecontrol' AND ((table_name='notification_metadata_events' AND column_name IN ('app_label','notification_key_hash','status','removed_at')) OR (table_name='devices' AND column_name IN ('privacy_notice_version','privacy_notice_accepted_at','asset_code')))");
  assert.equal(columns.rows.length, 7);
  const indexes = await database.query("SELECT indexname FROM pg_indexes WHERE schemaname='devicecontrol' AND indexname IN ('notification_metadata_key_idx','notification_metadata_package_time_idx','account_members_account_user_role_uq','account_member_credentials_username_uq','account_member_credentials_account_role_idx','devices_account_asset_code_uq')");
  assert.equal(indexes.rows.length, 6);
  const constraint = await database.query("SELECT convalidated FROM pg_constraint WHERE conrelid='devicecontrol.devices'::regclass AND conname='devices_privacy_notice_receipt_pair_ck'");
  assert.equal(constraint.rows[0].convalidated, true);
  const notificationStatusConstraint = await database.query("SELECT convalidated FROM pg_constraint WHERE conrelid='devicecontrol.notification_metadata_events'::regclass AND conname='notification_metadata_events_status_ck'");
  assert.equal(notificationStatusConstraint.rows[0].convalidated, true);
  await assert.rejects(database.query("UPDATE devicecontrol.notification_metadata_events SET status='unknown' WHERE device_id=$1", [ids.deviceId]));
  const notificationStatus = await database.query('SELECT status FROM devicecontrol.notification_metadata_events WHERE device_id=$1 ORDER BY sequence', [ids.deviceId]);
  assert.deepEqual(notificationStatus.rows.map((row) => row.status), ['removed', 'active']);
  const credentials = await database.query("SELECT to_regclass('devicecontrol.account_member_credentials') IS NOT NULL AS exists");
  assert.equal(credentials.rows[0].exists, true);
  const assetConstraint = await database.query("SELECT convalidated FROM pg_constraint WHERE conrelid='devicecontrol.devices'::regclass AND conname='devices_asset_code_format_ck'");
  assert.equal(assetConstraint.rows[0].convalidated, true);
  const allowlistDefault = await database.query("SELECT column_default FROM information_schema.columns WHERE table_schema='devicecontrol' AND table_name='notification_app_allowlists' AND column_name='grant_version'");
  assert.match(allowlistDefault.rows[0].column_default, /notification-metadata-v2/);
});

test('account member credentials are account-scoped, hashed, role-bound, audited and revocation invalidates membership',async(t)=>{
  const {database,repository}=await fixture(t);
  const first=await seedAccount(database),second=await seedAccount(database);
  const passwordHash=hashOwnerPassword('member-password-strong-2026');
  const created=await repository.upsertAccountMemberCredentialAtomically({accountId:first.accountId,actorUserId:first.ownerId,userId:'member-admin-1',username:'ops.admin',role:'admin',passwordHash});
  assert.equal(created.status,'created');
  assert.equal(created.member.role,'admin');
  const initialCredential=await repository.findAccountMemberCredential({accountId:first.accountId,username:'OPS.ADMIN'});
  assert.equal(initialCredential.userId,'member-admin-1');
  assert.equal(await repository.findAccountMemberCredential({accountId:second.accountId,username:'ops.admin'}),null);
  const stored=await database.query('SELECT password_hash,role FROM devicecontrol.account_member_credentials WHERE account_id=$1 AND user_id=$2',[first.accountId,'member-admin-1']);
  assert.equal(stored.rows[0].password_hash,passwordHash);
  assert.notEqual(stored.rows[0].password_hash,'member-password-strong-2026');
  const listed=await repository.listAccountMembers({accountId:first.accountId,actorUserId:first.ownerId});
  assert.deepEqual(listed.map(item=>({userId:item.userId,role:item.role,username:item.username,credentialConfigured:item.credentialConfigured})),[
    {userId:'member-admin-1',role:'admin',username:'ops.admin',credentialConfigured:true},
  ]);
  assert.deepEqual(await repository.listAccountMembers({accountId:second.accountId,actorUserId:second.ownerId}),[]);
  const updated=await repository.upsertAccountMemberCredentialAtomically({accountId:first.accountId,actorUserId:first.ownerId,userId:'member-admin-1',username:'ops.reader',role:'reader',passwordHash:hashOwnerPassword('member-password-reset-2026')});
  assert.equal(updated.status,'updated');
  const updatedCredential=await repository.findAccountMemberCredential({accountId:first.accountId,username:'ops.reader'});
  assert.equal(updatedCredential.role,'reader');
  assert.notEqual(updatedCredential.credentialVersion,initialCredential.credentialVersion,'credential version must advance on password/role updates');
  assert.equal(await repository.isActiveAccountMember({accountId:first.accountId,userId:'member-admin-1',role:'reader',credentialVersion:updatedCredential.credentialVersion}),true);
  assert.equal((await repository.revokeAccountMemberAtomically({accountId:first.accountId,actorUserId:first.ownerId,userId:first.ownerId})).status,'owner_protected');
  assert.equal((await repository.revokeAccountMemberAtomically({accountId:second.accountId,actorUserId:'not-an-owner',userId:'member-admin-1'})).status,'forbidden');
  assert.equal((await repository.revokeAccountMemberAtomically({accountId:first.accountId,actorUserId:first.ownerId,userId:'member-admin-1'})).status,'revoked');
  assert.equal(await repository.findAccountMemberCredential({accountId:first.accountId,username:'ops.reader'}),null);
  assert.equal(await repository.isActiveAccountMember({accountId:first.accountId,userId:'member-admin-1',role:'reader',credentialVersion:updatedCredential.credentialVersion}),false);
  const audit=await database.query("SELECT action FROM devicecontrol.security_audit_events WHERE account_id=$1 AND target_type='account_member' ORDER BY created_at,id",[first.accountId]);
  assert.deepEqual(audit.rows.map(row=>row.action),['account.member.created','account.member.updated','account.member.revoked']);
});

test('privacy notice receipts are active-device scoped, versioned, idempotent and audited only on first/new acceptance',async(t)=>{
  const {database,repository}=await fixture(t);
  const ids=await seedAccount(database);
  const acceptedAt='2026-11-28T10:00:00.000Z';
  assert.deepEqual(await repository.getDevicePrivacyNotice({accountId:ids.accountId,deviceId:ids.deviceId,requiredVersion:'privacy-notice-v2'}),{
    requiredVersion:'privacy-notice-v2',acceptedVersion:null,acceptedAt:null,current:false,
  });
  assert.equal((await repository.recordDevicePrivacyNoticeReceiptAtomically({accountId:ids.accountId,deviceId:ids.deviceId,version:'privacy-notice-v1',acceptedAt,requiredVersion:'privacy-notice-v2'})).status,'invalid');
  const first=await repository.recordDevicePrivacyNoticeReceiptAtomically({accountId:ids.accountId,deviceId:ids.deviceId,version:'privacy-notice-v2',requiredVersion:'privacy-notice-v2',acceptedAt});
  assert.equal(first.status,'accepted');
  assert.equal(first.unchanged,false);
  assert.equal(first.version,'privacy-notice-v2');
  assert.ok(Math.abs(Date.now()-Date.parse(first.acceptedAt))<5000,'stored receipt time is generated by the server');
  const duplicate=await repository.recordDevicePrivacyNoticeReceiptAtomically({accountId:ids.accountId,deviceId:ids.deviceId,version:'privacy-notice-v2',requiredVersion:'privacy-notice-v2',acceptedAt:'2026-11-28T11:00:00.000Z'});
  assert.equal(duplicate.unchanged,true);
  assert.equal(new Date(duplicate.acceptedAt).toISOString(),new Date(first.acceptedAt).toISOString());
  assert.equal((await repository.getDevicePrivacyNotice({accountId:ids.accountId,deviceId:ids.deviceId,requiredVersion:'privacy-notice-v2'})).current,true);
  const next=await repository.recordDevicePrivacyNoticeReceiptAtomically({accountId:ids.accountId,deviceId:ids.deviceId,version:'privacy-notice-v3',requiredVersion:'privacy-notice-v3',acceptedAt:'2026-11-28T12:00:00.000Z'});
  assert.equal(next.unchanged,false);
  assert.equal(next.version,'privacy-notice-v3');
  const audit=await database.query("SELECT actor_type,actor_id,action,safe_metadata FROM devicecontrol.security_audit_events WHERE account_id=$1 AND action='device.privacy_notice.accepted' ORDER BY created_at,id",[ids.accountId]);
  assert.equal(audit.rows.length,2);
  assert.ok(audit.rows.some(row=>row.actor_type==='device'&&row.actor_id===ids.deviceId&&row.action==='device.privacy_notice.accepted'&&row.safe_metadata.version==='privacy-notice-v2'));
  assert.ok(audit.rows.some(row=>row.safe_metadata.version==='privacy-notice-v3'));
  assert.equal((await repository.getDevicePrivacyNotice({accountId:ids.accountId,deviceId:ids.deviceId,requiredVersion:'privacy-notice-v3'})).current,true);
  assert.equal(await repository.getDevicePrivacyNotice({accountId:randomUUID(),deviceId:ids.deviceId}),null);
  await database.query("UPDATE devicecontrol.devices SET status='revoked' WHERE id=$1",[ids.deviceId]);
  assert.equal((await repository.recordDevicePrivacyNoticeReceiptAtomically({accountId:ids.accountId,deviceId:ids.deviceId,version:'privacy-notice-v3',requiredVersion:'privacy-notice-v3',acceptedAt})).status,'not_found');
});

test('heartbeat remains blocked until the current privacy notice is accepted',async(t)=>{
  const {database,repository}=await fixture(t);
  const ids=await seedAccount(database);
  const input={accountId:ids.accountId,deviceId:ids.deviceId,health:{requestId:randomUUID(),sequence:1,observedAt:new Date().toISOString(),batteryPercent:50,charging:false},receivedAt:new Date().toISOString()};
  assert.equal((await repository.updateDeviceHeartbeat(input)).status,'privacy_notice_required');
  await repository.recordDevicePrivacyNoticeReceiptAtomically({accountId:ids.accountId,deviceId:ids.deviceId,version:'privacy-notice-v3',acceptedAt:new Date().toISOString()});
  assert.equal((await repository.updateDeviceHeartbeat(input)).status,'accepted');
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.device_snapshots WHERE device_id=$1',[ids.deviceId])).rows[0].count,1);
  const storedHealthFields = await database.query('SELECT network_transport,app_health FROM devicecontrol.device_snapshots WHERE device_id=$1',[ids.deviceId]);
  assert.deepEqual(storedHealthFields.rows[0], { network_transport: null, app_health: null }, 'out-of-scope telemetry columns remain empty for new health records');
});

test('notification metadata transaction rejects missing or stale privacy notice receipts',async(t)=>{
  const {database,repository}=await fixture(t);
  const ids=await seedAccount(database);
  await database.query("INSERT INTO devicecontrol.capability_grants(id,device_id,capability,enabled,version,grant_version,granted_by_user_id) VALUES($1,$2,'selected_notification_metadata',true,1,'owner-grant-v1',$3)",[randomUUID(),ids.deviceId,ids.ownerId]);
  await database.query("INSERT INTO devicecontrol.device_consent_receipts(device_id,capability,consent_version,enabled,state_version,os_permission_state,user_action_at,received_at) VALUES($1,'selected_notification_metadata','notification-metadata-v2',true,1,'granted',now(),now())",[ids.deviceId]);
  await database.query("INSERT INTO devicecontrol.notification_app_allowlists(device_id,packages,version,grant_version) VALUES($1,jsonb_build_array($2::text),1,'notification-metadata-v2')",[ids.deviceId,'com.example.workportal']);
  const input={accountId:ids.accountId,deviceId:ids.deviceId,events:[],expectedGrantVersion:1,expectedGrantDisclosureVersion:'owner-grant-v1',expectedConsentVersion:'notification-metadata-v2',expectedAcceptedConsentVersion:'notification-metadata-v2',expectedAllowlistVersion:1,receivedAt:new Date().toISOString()};
  assert.equal((await repository.ingestNotificationMetadataAtomically(input)).status,'privacy_notice_required');
  await repository.recordDevicePrivacyNoticeReceiptAtomically({accountId:ids.accountId,deviceId:ids.deviceId,version:'privacy-notice-v3',acceptedAt:new Date().toISOString()});
  assert.equal((await repository.ingestNotificationMetadataAtomically(input)).status,'accepted');
  assert.equal((await repository.ingestNotificationMetadataAtomically({...input,expectedGrantDisclosureVersion:'owner-grant-v0'})).status,'rejected');
  assert.equal((await repository.ingestNotificationMetadataAtomically({...input,expectedAcceptedConsentVersion:'notification-metadata-v0'})).status,'rejected');
  assert.equal((await repository.ingestNotificationMetadataAtomically({...input,requiredPrivacyNoticeVersion:'privacy-notice-v4'})).status,'privacy_notice_required');
});

test('capability consent enabling requires a current privacy notice but disabling remains available',async(t)=>{
  const {database,repository}=await fixture(t);
  const ids=await seedAccount(database);
  const receivedAt=new Date().toISOString();
  const update={consentVersion:'device-consent-v1',osPermissionState:'not_required',userActionAt:receivedAt};
  assert.equal((await repository.updateDeviceConsent({accountId:ids.accountId,deviceId:ids.deviceId,capability:'device_health',update:{...update,enabled:true,expectedVersion:1},receivedAt})).status,'privacy_notice_required');
  assert.equal((await repository.updateDeviceConsent({accountId:ids.accountId,deviceId:ids.deviceId,capability:'device_health',update:{...update,enabled:false},receivedAt})).status,'updated');
  await repository.recordDevicePrivacyNoticeReceiptAtomically({accountId:ids.accountId,deviceId:ids.deviceId,version:'privacy-notice-v3',acceptedAt:receivedAt});
  assert.equal((await repository.updateDeviceConsent({accountId:ids.accountId,deviceId:ids.deviceId,capability:'device_health',update:{...update,enabled:true,expectedVersion:2},receivedAt})).status,'updated');
  const consentAudit=await database.query("SELECT safe_metadata FROM devicecontrol.security_audit_events WHERE account_id=$1 AND action='device.capability_consent.updated' ORDER BY created_at,id",[ids.accountId]);
  assert.equal(consentAudit.rows.length,2,'both independent enable/disable actions are audited');
  assert.ok(consentAudit.rows.some(row=>row.safe_metadata.enabled===false));
  assert.ok(consentAudit.rows.some(row=>row.safe_metadata.enabled===true));
});

test('security audit listing is account-scoped, bounded, filterable and cursor-stable',async(t)=>{
  const {database,repository}=await fixture(t);
  const first=await seedAccount(database);
  const second=await seedAccount(database);
  const at='2026-11-28T12:00:00.000Z';
  for(const [id,accountId,targetId,action] of [
    [randomUUID(),first.accountId,first.deviceId,'device.capability_consent.updated'],
    [randomUUID(),first.accountId,first.deviceId,'device.privacy_notice.accepted'],
    [randomUUID(),second.accountId,second.deviceId,'device.capability_consent.updated'],
  ]) await database.query(`INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome,safe_metadata,created_at)
    VALUES($1,$2,'user','test-user',$3,'device',$4,'success','{"safe":true}'::jsonb,$5)`,[id,accountId,action,targetId,at]);
  const pageOne=await repository.listSecurityAuditEvents({accountId:first.accountId,deviceId:first.deviceId,limit:1});
  assert.equal(pageOne.items.length,1);
  assert.equal(pageOne.items[0].targetId,first.deviceId);
  assert.equal(pageOne.items[0].metadata.safe,true);
  assert.equal(typeof pageOne.nextCursor,'string');
  const pageTwo=await repository.listSecurityAuditEvents({accountId:first.accountId,deviceId:first.deviceId,limit:1,cursor:pageOne.nextCursor});
  assert.equal(pageTwo.items.length,1);
  assert.notEqual(pageTwo.items[0].id,pageOne.items[0].id);
  assert.equal(typeof pageTwo.nextCursor,'string','a full page carries a cursor because the repository does not issue a count query');
  const pageThree=await repository.listSecurityAuditEvents({accountId:first.accountId,deviceId:first.deviceId,limit:1,cursor:pageTwo.nextCursor});
  assert.equal(pageThree.items.length,0);
  assert.equal(pageThree.nextCursor,null);
  assert.equal((await repository.listSecurityAuditEvents({accountId:second.accountId})).items.length,1);
  assert.equal((await repository.listSecurityAuditEvents({accountId:first.accountId,action:'device.privacy_notice.accepted'})).items.length,1);
});

test('FCM token registration requires a current notice and at least one active, permission-matched capability',async(t)=>{
  const {database,repository}=await fixture(t);
  const ids=await seedAccount(database);
  const sealedToken={ciphertext:'ciphertext',iv:'a'.repeat(16),authTag:'b'.repeat(24)};
  assert.equal((await repository.saveDevicePushToken({accountId:ids.accountId,deviceId:ids.deviceId,sealedToken})).status,'privacy_notice_required');
  await repository.recordDevicePrivacyNoticeReceiptAtomically({accountId:ids.accountId,deviceId:ids.deviceId,version:'privacy-notice-v3',acceptedAt:new Date().toISOString()});
  await database.query("UPDATE devicecontrol.device_consent_receipts SET enabled=false WHERE device_id=$1 AND capability='device_health'",[ids.deviceId]);
  assert.equal((await repository.saveDevicePushToken({accountId:ids.accountId,deviceId:ids.deviceId,sealedToken})).status,'capability_disabled');
  await database.query("UPDATE devicecontrol.accounts SET collection_paused_at=now() WHERE id=$1",[ids.accountId]);
  assert.equal((await repository.saveDevicePushToken({accountId:ids.accountId,deviceId:ids.deviceId,sealedToken})).status,'paused');
});

test('FCM tokens are removed when the last capability is revoked or the account is globally paused',async(t)=>{
  const {database,repository}=await fixture(t);
  const ids=await seedAccount(database);
  const now=new Date().toISOString();
  const sealedToken={ciphertext:'ciphertext',iv:'a'.repeat(16),authTag:'b'.repeat(24)};
  await repository.recordDevicePrivacyNoticeReceiptAtomically({accountId:ids.accountId,deviceId:ids.deviceId,version:'privacy-notice-v3',acceptedAt:now});
  assert.equal((await repository.saveDevicePushToken({accountId:ids.accountId,deviceId:ids.deviceId,sealedToken})).status,'saved');
  await repository.updateDeviceConsent({accountId:ids.accountId,deviceId:ids.deviceId,capability:'device_health',update:{enabled:false,consentVersion:'device-consent-v1',osPermissionState:'not_required',userActionAt:now},receivedAt:now});
  assert.equal((await database.query('SELECT 1 FROM devicecontrol.device_push_tokens WHERE device_id=$1',[ids.deviceId])).rowCount,0);
  await repository.updateDeviceConsent({accountId:ids.accountId,deviceId:ids.deviceId,capability:'device_health',update:{enabled:true,expectedVersion:2,consentVersion:'device-consent-v1',osPermissionState:'not_required',userActionAt:now},receivedAt:now});
  assert.equal((await repository.saveDevicePushToken({accountId:ids.accountId,deviceId:ids.deviceId,sealedToken})).status,'saved');
  await repository.setAccountCollectionPauseAtomically({accountId:ids.accountId,userId:ids.ownerId,collectionPaused:true,expectedVersion:0,now});
  assert.equal((await database.query('SELECT 1 FROM devicecontrol.device_push_tokens WHERE device_id=$1',[ids.deviceId])).rowCount,0);
});

test('migration 0010 backfills consumed file expiry and invalidates pre-pause upload intents idempotently', async (t) => {
  const database=new PGlite();
  t.after(async()=>database.close());
  for(const migration of [migration1,migration2,migration3,migration4,migration5,migration6,migration7,migration8,migration9])await database.exec(migration);
  const ids=await seedAccount(database);
  const grant=(await database.query("SELECT id FROM devicecontrol.capability_grants WHERE device_id=$1 AND capability='user_selected_files'",[ids.deviceId])).rows[0];
  const fileId=randomUUID();
  const expiresAt=new Date(Date.now()+5*60*1000);
  await database.query(`INSERT INTO devicecontrol.upload_intents(id,account_id,device_id,capability_grant_id,expected_grant_version,expected_consent_version,object_key,method,expected_size,expected_mime,expected_sha256,display_name,selection_source,expires_at,created_at,consumed_at)
    VALUES($1,$2,$3,$4,1,'device-consent-v1','device-files/migration-backfill','PUT',10,'image/png',$5,'backfill.png','android_document_picker',$6,now(),now())`,[fileId,ids.accountId,ids.deviceId,grant.id,'c'.repeat(64),expiresAt]);
  await database.query(`INSERT INTO devicecontrol.user_files(id,account_id,device_id,object_key,object_version_id,display_name,mime_type,size_bytes,sha256,scan_status,scanner_version,scanned_at,created_at)
    VALUES($1,$2,$3,'device-files/migration-backfill','version-1','backfill.png','image/png',10,$4,'clean','ClamAV 1.4',now(),now())`,[fileId,ids.accountId,ids.deviceId,'c'.repeat(64)]);
  await database.query('UPDATE devicecontrol.accounts SET collection_pause_version=2 WHERE id=$1',[ids.accountId]);
  await database.exec(migration10);
  const intent=(await database.query('SELECT collection_pause_version FROM devicecontrol.upload_intents WHERE id=$1',[fileId])).rows[0];
  const file=(await database.query('SELECT upload_url_expires_at FROM devicecontrol.user_files WHERE id=$1',[fileId])).rows[0];
  assert.equal(intent.collection_pause_version,1);
  assert.equal(new Date(file.upload_url_expires_at).getTime(),expiresAt.getTime());
  await database.exec(migration10);
  assert.equal((await database.query('SELECT collection_pause_version FROM devicecontrol.upload_intents WHERE id=$1',[fileId])).rows[0].collection_pause_version,1);
  assert.equal(new Date((await database.query('SELECT upload_url_expires_at FROM devicecontrol.user_files WHERE id=$1',[fileId])).rows[0].upload_url_expires_at).getTime(),expiresAt.getTime());
});

test('expired data-request leases cannot be renewed, deferred, failed or completed by a stale worker', async (t) => {
  const { database, repository } = await fixture(t);
  const ids = await seedAccount(database);
  const request = await repository.createDataRequest({ accountId: ids.accountId, userId: ids.ownerId, type: 'export' });
  const leaseMs = 1000;
  const startedAt = new Date(Date.now() + 60000);
  const job = await repository.claimDataRequestJob({ workerId: 'worker-a', now: startedAt, leaseMs });
  assert.equal(job.id != null, true);
  assert.equal(job.dataRequestId, request.id);
  assert.equal(job.leaseMs, leaseMs);
  assert.equal(new Date(job.lockedAt).getTime(), startedAt.getTime());

  const beforeExpiry = new Date(startedAt.getTime() + leaseMs - 1);
  assert.equal((await repository.renewDataRequestJobLease({ job, now: beforeExpiry, leaseMs })).status, 'renewed');
  const expiredAt = new Date(beforeExpiry.getTime() + leaseMs);
  assert.equal((await repository.renewDataRequestJobLease({ job, now: expiredAt, leaseMs })).status, 'lost', 'a worker cannot revive a lease at its exact expiry boundary');
  await assert.rejects(
    repository.deferDataRequestJob({ job, availableAt: new Date(expiredAt.getTime() + 60000), reason: 'storage_cleanup_required', now: expiredAt, leaseMs }),
    (error) => error?.code === 'job_lease_lost',
  );
  assert.equal((await repository.failDataRequestJob({ job, errorCode: 'late_worker_failure', now: expiredAt, leaseMs })).status, 'lease_lost');
  await assert.rejects(
    repository.completeExportJob({ job, payload: { stale: true }, now: expiredAt, leaseMs }),
    (error) => error?.code === 'job_lease_lost',
  );
  assert.equal((await database.query('SELECT status,locked_by FROM devicecontrol.data_request_jobs WHERE id=$1', [job.id])).rows[0].locked_by, 'worker-a');
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.data_request_artifacts WHERE data_request_id=$1', [request.id])).rows[0].count, 0);

  const replacement = await repository.claimDataRequestJob({ workerId: 'worker-b', now: expiredAt, leaseMs });
  assert.equal(replacement.id, job.id);
  assert.equal(replacement.attempts, 2);
  assert.equal((await repository.renewDataRequestJobLease({ job, now: new Date(expiredAt.getTime() + 1), leaseMs })).status, 'lost');
  assert.equal((await repository.renewDataRequestJobLease({ job: replacement, now: new Date(expiredAt.getTime() + 1), leaseMs })).status, 'renewed');
  await assert.rejects(
    repository.deferDataRequestJob({ job, availableAt: new Date(expiredAt.getTime() + 60000), reason: 'storage_cleanup_required', now: new Date(expiredAt.getTime() + 2), leaseMs }),
    (error) => error?.code === 'job_lease_lost',
  );
  assert.equal((await repository.failDataRequestJob({ job, errorCode: 'stale_worker_failure', now: new Date(expiredAt.getTime() + 2), leaseMs })).status, 'lease_lost');
  await assert.rejects(
    repository.completeExportJob({ job, payload: { stale: true }, now: new Date(expiredAt.getTime() + 2), leaseMs }),
    (error) => error?.code === 'job_lease_lost',
  );
  await repository.completeExportJob({ job: replacement, payload: { current: true }, now: new Date(expiredAt.getTime() + 2), leaseMs });
  assert.equal((await repository.listDataRequests({ accountId: ids.accountId })).items[0].status, 'completed');

  const deleteIds = await seedAccount(database);
  const deleteRequest = await repository.createDataRequest({ accountId: deleteIds.accountId, userId: deleteIds.ownerId, type: 'delete' });
  const deleteJob = await repository.claimDataRequestJob({ workerId: 'delete-worker-a', now: startedAt, leaseMs });
  assert.equal(deleteJob.dataRequestId, deleteRequest.id);
  await assert.rejects(
    repository.completeDeleteJob({ job: deleteJob, now: new Date(startedAt.getTime() + leaseMs), leaseMs }),
    (error) => error?.code === 'job_lease_lost',
  );
  const deleteReplacement = await repository.claimDataRequestJob({ workerId: 'delete-worker-b', now: new Date(startedAt.getTime() + leaseMs), leaseMs });
  assert.equal(deleteReplacement.id, deleteJob.id);
  await assert.rejects(
    repository.completeDeleteJob({ job: deleteJob, now: new Date(startedAt.getTime() + leaseMs + 1), leaseMs }),
    (error) => error?.code === 'job_lease_lost',
  );
  await repository.completeDeleteJob({ job: deleteReplacement, now: new Date(startedAt.getTime() + leaseMs + 1), leaseMs });
  assert.equal((await database.query('SELECT status FROM devicecontrol.accounts WHERE id=$1', [deleteIds.accountId])).rows[0].status, 'deleted');
});

test('durable export job is claimed, snapshot is consistent, artifact is private and request completes only after commit', async (t) => {
  const { database, repository } = await fixture(t);
  const ids = await seedAccount(database);
  const appSnapshotId=randomUUID();
  await database.query('INSERT INTO devicecontrol.installed_app_snapshots(id,device_id,sequence,captured_at,received_at) VALUES($1,$2,1,now(),now())',[appSnapshotId,ids.deviceId]);
  await database.query("INSERT INTO devicecontrol.installed_app_records(snapshot_id,package_name,label,version_name,version_code,system_app) VALUES($1,'com.example.exported','Exported app','2.0',20,false)",[appSnapshotId]);
  const request = await repository.createDataRequest({ accountId: ids.accountId, userId: ids.ownerId, type: 'export' });
  assert.equal(request.status, 'pending');
  assert.equal((await repository.listDataRequests({ accountId: ids.accountId })).items[0].status, 'pending');
  const job = await repository.claimDataRequestJob({ workerId: 'integration-worker' });
  assert.equal(job.dataRequestId, request.id);
  assert.equal(job.type, 'export');
  const snapshot = await repository.buildAccountExportSnapshot({ accountId: ids.accountId });
  assert.equal(snapshot.devices.length, 1);
  assert.equal(snapshot.devices[0].android_version, '15');
  assert.equal(snapshot.capabilityGrants.length, 1);
  assert.equal(snapshot.capabilityGrants[0].capability, 'device_health');
  assert.equal(snapshot.deviceConsents.length, 1);
  assert.equal(snapshot.deviceConsents[0].capability, 'device_health');
  assert.equal('installedAppSnapshots' in snapshot, false);
  assert.equal('files' in snapshot, false);
  assert.equal('locationSamples' in snapshot, false);
  assert.equal('devicePermissionStates' in snapshot, false);
  assert.ok(Array.isArray(snapshot.securityAuditEvents));
  assert.equal('fileContentDelivery' in snapshot, false);
  assert.equal('accessTokenHash' in snapshot, false);
  await repository.completeExportJob({ job, payload: snapshot });
  assert.equal((await repository.getDataRequestStatus({ accountId: ids.accountId, requestId: request.id })).status, 'completed');
  const artifact = await repository.getDataRequestArtifact({ accountId: ids.accountId, requestId: request.id });
  assert.equal(artifact.payload.devices[0].id, ids.deviceId);
  assert.equal(await repository.getDataRequestArtifact({ accountId: randomUUID(), requestId: request.id }), null);
});

test('data-request worker can renew only its own active lease', async (t) => {
  const { database, repository } = await fixture(t);
  const ids = await seedAccount(database);
  const request = await repository.createDataRequest({ accountId: ids.accountId, userId: ids.ownerId, type: 'export' });
  const job = await repository.claimDataRequestJob({ workerId: 'lease-renewal-worker' });
  const before = (await database.query('SELECT locked_at FROM devicecontrol.data_request_jobs WHERE id=$1', [job.id])).rows[0].locked_at;
  const renewedAt = new Date(new Date(before).getTime() + 1500);
  assert.deepEqual(await repository.renewDataRequestJobLease({ job, now: renewedAt }), { status: 'renewed' });
  const after = (await database.query('SELECT locked_at FROM devicecontrol.data_request_jobs WHERE id=$1', [job.id])).rows[0].locked_at;
  assert.equal(new Date(after).getTime(), renewedAt.getTime());
  assert.deepEqual(await repository.renewDataRequestJobLease({ job: { ...job, workerId: 'other-worker' }, now: new Date() }), { status: 'lost' });
  assert.equal((await repository.getDataRequestStatus({ accountId: ids.accountId, requestId: request.id })).status, 'processing');
});

test('expired data-request lease cannot renew, defer, complete or fail before another worker reclaims it', async (t) => {
  const { database, repository } = await fixture(t);
  const ids = await seedAccount(database);
  const request = await repository.createDataRequest({ accountId: ids.accountId, userId: ids.ownerId, type: 'export' });
  const leaseMs = 1000;
  const claimedAt = new Date(Date.now() + 1000);
  const job = await repository.claimDataRequestJob({ workerId: 'expired-worker', now: claimedAt, leaseMs });
  assert.equal(job.leaseMs, leaseMs);
  const expiredAt = new Date(claimedAt.getTime() + leaseMs + 1);

  assert.deepEqual(await repository.renewDataRequestJobLease({ job, now: expiredAt }), { status: 'lost' });
  await assert.rejects(repository.deferDataRequestJob({
    job, availableAt: new Date(expiredAt.getTime() + 60000), reason: 'storage_cleanup_required', now: expiredAt,
  }), { code: 'job_lease_lost' });
  await assert.rejects(repository.completeExportJob({ job, payload: {}, now: expiredAt }), { code: 'job_lease_lost' });
  await assert.rejects(repository.completeDeleteJob({ job, now: expiredAt }), { code: 'job_lease_lost' });
  assert.deepEqual(await repository.failDataRequestJob({ job, errorCode: 'stale_worker', now: expiredAt }), { status: 'lease_lost' });

  const unchanged = await database.query('SELECT status,locked_by,locked_at FROM devicecontrol.data_request_jobs WHERE id=$1', [job.id]);
  assert.equal(unchanged.rows[0].status, 'processing');
  assert.equal(unchanged.rows[0].locked_by, 'expired-worker');
  assert.equal(new Date(unchanged.rows[0].locked_at).getTime(), claimedAt.getTime());

  const reclaimed = await repository.claimDataRequestJob({ workerId: 'replacement-worker', now: expiredAt, leaseMs });
  assert.equal(reclaimed.id, job.id);
  assert.equal(reclaimed.workerId, 'replacement-worker');
  assert.deepEqual(await repository.renewDataRequestJobLease({ job: reclaimed, now: new Date(expiredAt.getTime() + 500) }), { status: 'renewed' });
  await repository.completeExportJob({ job: reclaimed, payload: { recovered: true }, now: new Date(expiredAt.getTime() + 500) });
  assert.equal((await repository.getDataRequestStatus({ accountId: ids.accountId, requestId: request.id })).status, 'completed');
});

test('refresh rotation, replay detection and device revocation use the account-to-device-to-family-to-credential lock order', async (t) => {
  const { database, repository } = await fixture(t);
  const ids = await seedAccount(database);
  const familyId=randomUUID();
  const credentialId=randomUUID();
  const refreshHash='1'.repeat(64);
  await database.query("INSERT INTO devicecontrol.device_credential_families(id,device_id,generation,status,created_at) VALUES($1,$2,1,'active',now())",[familyId,ids.deviceId]);
  await database.query(`INSERT INTO devicecontrol.device_credentials(id,family_id,device_id,generation,access_token_hash,refresh_token_hash,access_expires_at,refresh_expires_at,created_at)
    VALUES($1,$2,$3,1,$4,$5,now()+interval '5 minutes',now()+interval '1 day',now())`,[credentialId,familyId,ids.deviceId,'2'.repeat(64),refreshHash]);
  const next={accessTokenHash:'3'.repeat(64),refreshTokenHash:'4'.repeat(64),accessExpiresAt:new Date(Date.now()+300000),refreshExpiresAt:new Date(Date.now()+86400000)};
  assert.equal((await repository.rotateRefreshTokenAtomically({refreshTokenHash:refreshHash,next,now:new Date(),requestId:randomUUID()})).status,'rotated');
  assert.equal((await repository.rotateRefreshTokenAtomically({refreshTokenHash:refreshHash,next:{...next,refreshTokenHash:'5'.repeat(64)},now:new Date(),requestId:randomUUID()})).status,'replay');
  assert.equal((await database.query('SELECT status FROM devicecontrol.device_credential_families WHERE id=$1',[familyId])).rows[0].status,'revoked');
  assert.equal((await repository.revokeDeviceAndCredentialFamiliesAtomically({deviceId:ids.deviceId,revokedAt:new Date(),actorType:'system',actorId:'integration-test'})).status,'revoked');
  assert.equal((await database.query('SELECT status FROM devicecontrol.devices WHERE id=$1',[ids.deviceId])).rows[0].status,'revoked');
});

test('delete job fails transactionally while any active object or unconsumed intent needs storage cleanup', async (t) => {
  const { database, repository } = await fixture(t);
  const ids = await seedAccount(database, { withFile: true });
  const request = await repository.createDataRequest({ accountId: ids.accountId, userId: ids.ownerId, type: 'delete' });
  const job = await repository.claimDataRequestJob({ workerId: 'integration-worker' });
  await assert.rejects(repository.completeDeleteJob({ job }), { code: 'storage_cleanup_required' });
  const account = await database.query('SELECT status FROM devicecontrol.accounts WHERE id=$1', [ids.accountId]);
  const device = await database.query('SELECT id FROM devicecontrol.devices WHERE id=$1', [ids.deviceId]);
  const file = await database.query('SELECT id FROM devicecontrol.user_files WHERE id=$1', [ids.fileId]);
  assert.equal(account.rows[0].status, 'active');
  assert.equal(device.rowCount, 1);
  assert.equal(file.rowCount, 1);
  assert.equal((await repository.getDataRequestStatus({ accountId: ids.accountId, requestId: request.id })).status, 'processing');
});

test('delete job removes device data only after file metadata is safely deleted and preserves redacted audit', async (t) => {
  const { database, repository } = await fixture(t);
  const ids = await seedAccount(database, { withFile: true });
  // Simulate the already-verified exact-version object deletion path.
  await repository.markUserFileDeletedAtomically({
    accountId: ids.accountId, deviceId: ids.deviceId, fileId: ids.fileId,
    objectVersionId: 'version-1', userId: ids.ownerId,
  });
  await database.query('DELETE FROM devicecontrol.upload_intents WHERE account_id=$1', [ids.accountId]);
  const request = await repository.createDataRequest({ accountId: ids.accountId, userId: ids.ownerId, type: 'delete' });
  const job = await repository.claimDataRequestJob({ workerId: 'integration-worker' });
  await repository.completeDeleteJob({ job });
  const account = await database.query('SELECT status,name,deleted_at,collection_paused_at,collection_pause_actor_id FROM devicecontrol.accounts WHERE id=$1', [ids.accountId]);
  const device = await database.query('SELECT id FROM devicecontrol.devices WHERE id=$1', [ids.deviceId]);
  const member = await database.query('SELECT user_id FROM devicecontrol.account_members WHERE account_id=$1', [ids.accountId]);
  const audit = await database.query("SELECT actor_id,target_id,safe_metadata FROM devicecontrol.security_audit_events WHERE account_id=$1", [ids.accountId]);
  assert.equal(account.rows[0].status, 'deleted');
  assert.equal(account.rows[0].name, '');
  assert.ok(account.rows[0].deleted_at);
  assert.ok(account.rows[0].collection_paused_at);
  assert.equal(account.rows[0].collection_pause_actor_id, null);
  assert.equal(device.rowCount, 0);
  assert.equal(member.rowCount, 0);
  assert.ok(audit.rows.every((row) => row.actor_id === 'redacted' && row.target_id === 'redacted' && JSON.stringify(row.safe_metadata) === '{}'));
  assert.equal((await repository.getDataRequestStatus({ accountId: ids.accountId, requestId: request.id })).status, 'completed');
});

test('upload intent and file registration enforce grant/consent versions and immutable object version', async (t) => {
  const { database, repository } = await fixture(t);
  const ids = await seedAccount(database);
  const grant = (await database.query("SELECT id FROM devicecontrol.capability_grants WHERE device_id=$1 AND capability='user_selected_files'", [ids.deviceId])).rows[0];
  const fileId = randomUUID();
  const intent = {
    id: fileId, accountId: ids.accountId, deviceId: ids.deviceId, capabilityGrantId: grant.id,
    expectedGrantVersion: 1, expectedConsentVersion: 'device-consent-v1', objectKey: 'device-files/upload-1',
    method: 'PUT', expectedSizeBytes: 10, expectedMimeType: 'image/png', expectedSha256: 'c'.repeat(64),
    displayName: 'chosen.png', selectionSource: 'android_document_picker',
    expiresAt: new Date(Date.now()+60000), createdAt: new Date(),
  };
  await repository.createUploadIntentAtomically(intent);
  const found = await repository.findUploadIntentForDevice({ fileId, accountId: ids.accountId, deviceId: ids.deviceId });
  assert.equal(found.objectKey, intent.objectKey);
  const completed = await repository.completeUploadIntentAtomically({
    fileId, accountId: ids.accountId, deviceId: ids.deviceId, objectKey: intent.objectKey,
    verifiedObjectVersionId: 's3-version-1', capabilityGrantId: grant.id, expectedGrantVersion: 1, expectedConsentVersion: 'device-consent-v1',
    verifiedSizeBytes: 10, verifiedMimeType: 'image/png', verifiedSha256: 'c'.repeat(64),
    scanStatus: 'clean', scannerVersion: 'ClamAV 1.4', scannedAt: new Date(), completedAt: new Date(),
  });
  assert.equal(completed.status, 'completed');
  const file = await repository.findUserFileForOwner({ accountId: ids.accountId, deviceId: ids.deviceId, fileId });
  assert.equal(file.object_version_id, 's3-version-1');
  assert.equal((await repository.markUserFileDeletedAtomically({
    accountId: ids.accountId, deviceId: ids.deviceId, fileId, objectVersionId: 's3-version-1', userId: ids.ownerId,
  })).status, 'upload_url_active');
  assert.equal((await repository.markUserFileDeletedAtomically({
    accountId: ids.accountId, deviceId: ids.deviceId, fileId, objectVersionId: 'wrong-version', userId: ids.ownerId,
  })).status, 'version_mismatch');

  const prePauseIntent = { ...intent, id: randomUUID(), objectKey: 'device-files/pre-pause-intent', expiresAt: new Date(Date.now()+60000) };
  await repository.createUploadIntentAtomically(prePauseIntent);
  assert.equal((await repository.setAccountCollectionPauseAtomically({ accountId: ids.accountId, userId: ids.ownerId, collectionPaused: true, expectedVersion: 0 })).status, 'updated');
  assert.equal((await repository.setAccountCollectionPauseAtomically({ accountId: ids.accountId, userId: ids.ownerId, collectionPaused: false, expectedVersion: 1 })).status, 'updated');
  const invalidated = await repository.findUploadIntentForDevice({ fileId: prePauseIntent.id, accountId: ids.accountId, deviceId: ids.deviceId });
  assert.equal(invalidated.pauseVersionChanged, true);
  assert.equal((await repository.completeUploadIntentAtomically({
    fileId: prePauseIntent.id, accountId: ids.accountId, deviceId: ids.deviceId, objectKey: prePauseIntent.objectKey,
    verifiedObjectVersionId: 's3-version-stale', capabilityGrantId: grant.id, expectedGrantVersion: 1, expectedConsentVersion: 'device-consent-v1',
    verifiedSizeBytes: 10, verifiedMimeType: 'image/png', verifiedSha256: 'c'.repeat(64),
    scanStatus: 'clean', scannerVersion: 'ClamAV 1.4', scannedAt: new Date(), completedAt: new Date(),
  })).status, 'pause_version_changed');
  const postResumeIntent = { ...prePauseIntent, id: randomUUID(), objectKey: 'device-files/post-resume-intent', expiresAt: new Date(Date.now()+60000) };
  await repository.createUploadIntentAtomically(postResumeIntent);
  assert.equal((await repository.findUploadIntentForDevice({ fileId: postResumeIntent.id, accountId: ids.accountId, deviceId: ids.deviceId })).pauseVersionChanged, false);
});

test('real PostgreSQL capability state revokes device consent with owner grant and gates heartbeat until fresh opt-in', async (t) => {
  const { database, repository } = await fixture(t);
  const ids = await seedAccount(database,{withPrivacyNotice:true});
  let [state] = await repository.getDeviceCapabilities({ accountId: ids.accountId, deviceId: ids.deviceId });
  assert.equal(state.enabled, true);
  assert.equal(state.state, 'enabled');
  const firstEvent=await ingestDeviceEvent(ids.deviceId,{
    eventId:randomUUID(),sequence:1,eventType:'sync_succeeded',capability:'device_health',
    occurredAt:new Date().toISOString(),metadata:{},
  },repository,Date.now(),ids.accountId);
  assert.equal(firstEvent.status,'accepted');
  const firstHealthSnapshot=await repository.updateDeviceHeartbeat({
    accountId:ids.accountId,deviceId:ids.deviceId,
    health:{requestId:randomUUID(),sequence:1,observedAt:new Date().toISOString(),batteryPercent:42,charging:false},
    receivedAt:new Date().toISOString(),requiredOwnerGrantVersion:'owner-grant-v1',
    requiredDeviceConsentVersion:'device-consent-v1',requiredPrivacyNoticeVersion:'privacy-notice-v3',
  });
  assert.equal(firstHealthSnapshot.status,'accepted');
  assert.equal((await repository.listBatteryHistory({accountId:ids.accountId,deviceId:ids.deviceId})).items[0].batteryPercent,42);
  assert.equal((await repository.listOwnedDevices({accountId:ids.accountId})).items[0].batteryPercent,42);
  await repository.updateOwnerCapabilityGrant({
    accountId: ids.accountId, deviceId: ids.deviceId, capability: 'device_health',
    update: { enabled: false, expectedVersion: 1, grantVersion: 'owner-grant-v1' }, userId: ids.ownerId,
  });
  [state] = await repository.getDeviceCapabilities({ accountId: ids.accountId, deviceId: ids.deviceId });
  assert.equal(state.enabled, false);
  assert.equal(state.deviceConsentEnabled, false);
  assert.equal(state.state, 'revoked');
  assert.deepEqual((await repository.listBatteryHistory({accountId:ids.accountId,deviceId:ids.deviceId})).items,[],'historical health data is hidden immediately after owner grant revocation');
  const revokedDevice=(await repository.listOwnedDevices({accountId:ids.accountId})).items.find((item)=>item.id===ids.deviceId);
  assert.equal(revokedDevice.batteryPercent,null);
  assert.equal(revokedDevice.charging,null);
  assert.equal(revokedDevice.batteryObservedAt,null);
  const revokedEvent=await ingestDeviceEvent(ids.deviceId,{
    eventId:randomUUID(),sequence:2,eventType:'sync_succeeded',capability:'device_health',
    occurredAt:new Date().toISOString(),metadata:{},
  },repository,Date.now(),ids.accountId);
  assert.equal(revokedEvent.status,'rejected');
  const rejected = await repository.updateDeviceHeartbeat({
    accountId: ids.accountId, deviceId: ids.deviceId,
    health: { requestId: randomUUID(), sequence: 2, observedAt: new Date().toISOString(), batteryPercent: 50, charging: false },
    receivedAt: new Date().toISOString(),
  });
  assert.equal(rejected.status, 'rejected');
  await repository.updateOwnerCapabilityGrant({
    accountId: ids.accountId, deviceId: ids.deviceId, capability: 'device_health',
    update: { enabled: true, expectedVersion: 2, grantVersion: 'owner-grant-v1' }, userId: ids.ownerId,
  });
  [state] = await repository.getDeviceCapabilities({ accountId: ids.accountId, deviceId: ids.deviceId });
  assert.equal(state.enabled, false);
  assert.equal(state.state, 'disabled');
  assert.deepEqual((await repository.listBatteryHistory({accountId:ids.accountId,deviceId:ids.deviceId})).items,[],'re-enabling the owner grant alone cannot restore access without fresh device consent');
  await repository.updateDeviceConsent({
    accountId: ids.accountId, deviceId: ids.deviceId, capability: 'device_health',
    update: { enabled: true, expectedVersion: state.version, consentVersion: 'device-consent-v1', osPermissionState: 'not_required', userActionAt: new Date().toISOString() },
    receivedAt: new Date().toISOString(),
  });
  [state] = await repository.getDeviceCapabilities({ accountId: ids.accountId, deviceId: ids.deviceId });
  assert.equal(state.enabled, true);
  assert.equal((await repository.listBatteryHistory({accountId:ids.accountId,deviceId:ids.deviceId})).items[0].batteryPercent,42);
  const accepted = await repository.updateDeviceHeartbeat({
    accountId: ids.accountId, deviceId: ids.deviceId,
    health: { requestId: randomUUID(), sequence: 2, observedAt: new Date().toISOString(), batteryPercent: 50, charging: false },
    receivedAt: new Date().toISOString(),
  });
  assert.equal(accepted.status, 'accepted');
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.device_snapshots WHERE device_id=$1', [ids.deviceId])).rows[0].count, 2);
});

test('heartbeat records metadata changes per snapshot, preserves omitted metadata, and limits history to 30 days', async (t) => {
  const { database, repository } = await fixture(t);
  const ids = await seedAccount(database,{withPrivacyNotice:true});
  await database.query(`INSERT INTO devicecontrol.device_snapshots(id,device_id,request_id,sequence,observed_at,received_at,battery_percent,charging,network_transport,app_health)
    VALUES($1,$2,$3,10,now()-interval '2 days',now()-interval '2 days',55,false,'unknown','unknown')`, [randomUUID(), ids.deviceId, randomUUID()]);
  await database.query(`INSERT INTO devicecontrol.device_snapshots(id,device_id,request_id,sequence,observed_at,received_at,battery_percent,charging,network_transport,app_health)
    VALUES($1,$2,$3,11,now()-interval '31 days',now()-interval '31 days',40,false,'unknown','unknown')`, [randomUUID(), ids.deviceId, randomUUID()]);

  const firstMetadata = { manufacturer: 'Google', model: 'Pixel 9', androidVersion: '15', androidSdk: 35, appVersion: '1.0.0' };
  const secondMetadata = { manufacturer: 'Samsung', model: 'Galaxy S26', androidVersion: '16', androidSdk: 36, appVersion: '1.1.0' };
  const heartbeat = (sequence, deviceInfo) => repository.updateDeviceHeartbeat({
    accountId: ids.accountId, deviceId: ids.deviceId,
    health: { requestId: randomUUID(), sequence, observedAt: new Date(Date.now() + sequence * 1000).toISOString(), batteryPercent: 70 - sequence, charging: false, ...(deviceInfo ? { deviceInfo } : {}) },
    receivedAt: new Date().toISOString(),
  });
  assert.equal((await heartbeat(1, firstMetadata)).status, 'accepted');
  assert.equal((await heartbeat(2, secondMetadata)).status, 'accepted');
  assert.equal((await heartbeat(3)).status, 'accepted');

  const device = await database.query('SELECT manufacturer,model,android_version,android_sdk,app_version FROM devicecontrol.devices WHERE id=$1', [ids.deviceId]);
  assert.deepEqual(device.rows[0], { manufacturer: 'Samsung', model: 'Galaxy S26', android_version: '16', android_sdk: 36, app_version: '1.1.0' });
  const history = await repository.listBatteryHistory({ accountId: ids.accountId, deviceId: ids.deviceId, limit: 100 });
  assert.deepEqual(history.items.map((item) => item.sequence), [3, 2, 1, 10]);
  assert.equal(history.items[0].manufacturer, 'Samsung');
  assert.equal(history.items[0].model, 'Galaxy S26');
  assert.equal(history.items[0].androidVersion, '16');
  assert.equal(history.items[0].androidSdk, 36);
  assert.equal(history.items[0].appVersion, '1.1.0');
  assert.equal(history.items[1].manufacturer, 'Samsung');
  assert.equal(history.items[2].manufacturer, 'Google');
  assert.equal(history.items[3].manufacturer, null);
  assert.equal(history.items[3].model, null);
  assert.equal(history.items.some((item) => item.sequence === 11), false);

  const extraSnapshots = Array.from({ length: 125 }, (_, index) => {
    const receivedAt = new Date(Date.now() - index * 1000).toISOString();
    const observedAt = new Date(Date.now() - (125 - index) * 86400000).toISOString();
    return [randomUUID(), ids.deviceId, randomUUID(), 1000 + index, observedAt, receivedAt, 50, false, 'unknown', 'unknown'];
  });
  const values = extraSnapshots.map((_, index) => `($${index * 10 + 1},$${index * 10 + 2},$${index * 10 + 3},$${index * 10 + 4},$${index * 10 + 5},$${index * 10 + 6},$${index * 10 + 7},$${index * 10 + 8},$${index * 10 + 9},$${index * 10 + 10})`).join(',');
  await database.query(`INSERT INTO devicecontrol.device_snapshots(id,device_id,request_id,sequence,observed_at,received_at,battery_percent,charging,network_transport,app_health) VALUES ${values}`, extraSnapshots.flat());
  const extendedHistory = await repository.listBatteryHistory({ accountId: ids.accountId, deviceId: ids.deviceId, limit: 150 });
  assert.equal(extendedHistory.items.length, 129, 'requested history may exceed the previous 100-row ceiling');
  assert.equal(extendedHistory.items[0].sequence, 1000, 'history is ordered by server receive time rather than client observation clock');
  assert.ok(extendedHistory.items[0].observedAt < extendedHistory.items[1].observedAt, 'client timestamps do not control history ordering');
});

test('migration 0011 leaves pre-existing snapshot metadata NULL and enforces bounded optional values', async (t) => {
  const database = new PGlite();
  t.after(async () => database.close());
  for (const migration of [migration1, migration2, migration3, migration4, migration5, migration6, migration7, migration8, migration9, migration10]) await database.exec(migration);
  const accountId = randomUUID(), deviceId = randomUUID();
  await database.query('INSERT INTO devicecontrol.accounts(id,name) VALUES($1,$2)', [accountId, 'Migration metadata test']);
  await database.query('INSERT INTO devicecontrol.devices(id,account_id,installation_id,label,status) VALUES($1,$2,$3,$4,\'active\')', [deviceId, accountId, randomUUID(), 'Legacy device']);
  const snapshotId = randomUUID();
  await database.query(`INSERT INTO devicecontrol.device_snapshots(id,device_id,request_id,sequence,observed_at,received_at,battery_percent,charging,network_transport,app_health)
    VALUES($1,$2,$3,1,now(),now(),50,false,'unknown','unknown')`, [snapshotId, deviceId, randomUUID()]);
  await database.exec(migration11);
  const legacy = await database.query('SELECT manufacturer,model,android_version,android_sdk,app_version FROM devicecontrol.device_snapshots WHERE id=$1', [snapshotId]);
  assert.deepEqual(legacy.rows[0], { manufacturer: null, model: null, android_version: null, android_sdk: null, app_version: null });
  await assert.rejects(database.query(`INSERT INTO devicecontrol.device_snapshots(id,device_id,request_id,sequence,observed_at,received_at,manufacturer)
    VALUES($1,$2,$3,2,now(),now(),$4)`, [randomUUID(), deviceId, randomUUID(), 'x'.repeat(81)]));
  await assert.rejects(database.query(`INSERT INTO devicecontrol.device_snapshots(id,device_id,request_id,sequence,observed_at,received_at,android_sdk)
    VALUES($1,$2,$3,3,now(),now(),25)`, [randomUUID(), deviceId, randomUUID()]));
});

test('worker processes export and deletion requests against PostgreSQL without treating enqueue as completion', async (t) => {
  const { database, repository } = await fixture(t);
  const exportAccount = await seedAccount(database);
  const exportRequest = await repository.createDataRequest({ accountId: exportAccount.accountId, userId: exportAccount.ownerId, type: 'export' });
  assert.equal((await repository.getDataRequestStatus({ accountId: exportAccount.accountId, requestId: exportRequest.id })).status, 'pending');
  assert.equal(await processOneDataRequest(repository, 'integration-worker'), true);
  assert.equal((await repository.getDataRequestStatus({ accountId: exportAccount.accountId, requestId: exportRequest.id })).status, 'completed');
  assert.ok(await repository.getDataRequestArtifact({ accountId: exportAccount.accountId, requestId: exportRequest.id }));

  const deleteAccount = await seedAccount(database);
  const deleteRequest = await repository.createDataRequest({ accountId: deleteAccount.accountId, userId: deleteAccount.ownerId, type: 'delete' });
  assert.equal(await processOneDataRequest(repository, 'integration-worker'), true);
  assert.equal((await repository.getDataRequestStatus({ accountId: deleteAccount.accountId, requestId: deleteRequest.id })).status, 'completed');
  assert.equal((await database.query('SELECT status FROM devicecontrol.accounts WHERE id=$1', [deleteAccount.accountId])).rows[0].status, 'deleted');
});

test('worker retries a deletion job with an active object and leaves all account data intact', async (t) => {
  const { database, repository } = await fixture(t);
  const ids = await seedAccount(database, { withFile: true });
  // This scenario covers an active stored file only; cancel the fixture's
  // separate pending upload intent so it cannot defer the worker first.
  await database.query('DELETE FROM devicecontrol.upload_intents WHERE account_id=$1', [ids.accountId]);
  const request = await repository.createDataRequest({ accountId: ids.accountId, userId: ids.ownerId, type: 'delete' });
  assert.equal(await processOneDataRequest(repository, 'integration-worker'), true);
  assert.equal((await repository.getDataRequestStatus({ accountId: ids.accountId, requestId: request.id })).status, 'pending');
  const job = await database.query('SELECT status,attempts,last_error_code FROM devicecontrol.data_request_jobs WHERE data_request_id=$1', [request.id]);
  assert.equal(job.rows[0].status, 'pending');
  assert.equal(job.rows[0].attempts, 0);
  assert.equal(job.rows[0].last_error_code, 'storage_cleanup_required');
  assert.equal((await database.query('SELECT status FROM devicecontrol.accounts WHERE id=$1', [ids.accountId])).rows[0].status, 'active');
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.user_files WHERE account_id=$1 AND deleted_at IS NULL', [ids.accountId])).rows[0].count, 1);
});

test('worker deletes every version for exact file and expired intent keys before completing account deletion', async (t) => {
  const { database, repository } = await fixture(t);
  const ids = await seedAccount(database, { withFile: true });
  await database.query("UPDATE devicecontrol.upload_intents SET expires_at=now()-interval '2 minutes' WHERE account_id=$1", [ids.accountId]);
  const grant=(await database.query("SELECT id FROM devicecontrol.capability_grants WHERE device_id=$1 AND capability='user_selected_files'",[ids.deviceId])).rows[0];
  await database.query(`INSERT INTO devicecontrol.upload_intents(id,account_id,device_id,capability_grant_id,expected_grant_version,expected_consent_version,object_key,method,expected_size,expected_mime,expected_sha256,display_name,selection_source,expires_at,created_at,consumed_at)
    VALUES($1,$2,$3,$4,1,'device-consent-v1','device-files/existing','PUT',10,'image/png',$5,'existing.png','android_document_picker',now()-interval '2 minutes',now()-interval '3 minutes',now()-interval '3 minutes')`,[ids.fileId,ids.accountId,ids.deviceId,grant.id,'c'.repeat(64)]);
  const request = await repository.createDataRequest({ accountId: ids.accountId, userId: ids.ownerId, type: 'delete' });
  const deletedKeys=[];
  const quarantineKeys=[];
  const deletionExpiries=[];
  const storage={async deleteObjectKey({objectKey,uploadUrlExpiresAt}){deletedKeys.push(objectKey);deletionExpiries.push(uploadUrlExpiresAt);},async deleteQuarantineObjects({objectKey}){quarantineKeys.push(objectKey);}};
  assert.equal(await processOneDataRequest(repository, 'integration-worker', new Date(), storage), true);
  assert.deepEqual(deletedKeys.sort(), ['device-files/existing','device-files/pending']);
  assert.equal(deletionExpiries.length,2);
  assert.ok(deletionExpiries.every((expiry)=>Date.parse(expiry)+60000<=Date.now()));
  assert.deepEqual(quarantineKeys.sort(), ['device-files/existing','device-files/pending']);
  assert.equal((await repository.getDataRequestStatus({ accountId: ids.accountId, requestId: request.id })).status, 'completed');
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.user_files WHERE account_id=$1', [ids.accountId])).rows[0].count, 0);
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.upload_intents WHERE account_id=$1', [ids.accountId])).rows[0].count, 0);
  assert.equal((await database.query('SELECT status FROM devicecontrol.accounts WHERE id=$1', [ids.accountId])).rows[0].status, 'deleted');
});

test('worker defers account deletion while a consumed upload URL remains valid plus grace', async (t) => {
  const { database, repository } = await fixture(t);
  const ids = await seedAccount(database, { withFile: true });
  await database.query("UPDATE devicecontrol.upload_intents SET consumed_at=now(),expires_at=now()+interval '5 minutes' WHERE account_id=$1", [ids.accountId]);
  const request = await repository.createDataRequest({ accountId: ids.accountId, userId: ids.ownerId, type: 'delete' });
  const deletedKeys=[];
  const storage={async deleteObjectKey({objectKey}){deletedKeys.push(objectKey);}};
  assert.equal(await processOneDataRequest(repository, 'integration-worker', new Date(), storage), true);
  assert.deepEqual(deletedKeys, []);
  assert.equal((await repository.getDataRequestStatus({ accountId: ids.accountId, requestId: request.id })).status, 'pending');
  assert.equal((await database.query('SELECT status FROM devicecontrol.accounts WHERE id=$1', [ids.accountId])).rows[0].status, 'active');
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.upload_intents WHERE account_id=$1', [ids.accountId])).rows[0].count, 1);
  const job=await database.query('SELECT last_error_code,available_at FROM devicecontrol.data_request_jobs WHERE data_request_id=$1',[request.id]);
  assert.equal(job.rows[0].last_error_code,'upload_intents_pending');
  assert.ok(new Date(job.rows[0].available_at).getTime()>=Date.now()+4*60*1000);
});

test('maintenance reaper removes expired rate-limit buckets but preserves live buckets', async (t) => {
  const { database, repository } = await fixture(t);
  await database.query("INSERT INTO devicecontrol.rate_limit_buckets(bucket_key,window_started_at,count,expires_at) VALUES('expired-key',now()-interval '2 hours',3,now()-interval '1 second'),('live-key',now(),1,now()+interval '1 hour')");
  await repository.reapExhaustedJobs({ now: new Date() });
  const rows=await database.query('SELECT bucket_key FROM devicecontrol.rate_limit_buckets ORDER BY bucket_key');
  assert.deepEqual(rows.rows.map((row)=>row.bucket_key),['live-key']);
});

test('global worker sweep removes expired unconsumed upload objects but retains consumed file intents', async (t) => {
  const { database, repository } = await fixture(t);
  const ids = await seedAccount(database);
  const grant=(await database.query("SELECT id FROM devicecontrol.capability_grants WHERE device_id=$1 AND capability='user_selected_files'",[ids.deviceId])).rows[0];
  const expiredId=randomUUID();
  const consumedId=randomUUID();
  const insertIntent=`INSERT INTO devicecontrol.upload_intents(id,account_id,device_id,capability_grant_id,expected_grant_version,expected_consent_version,object_key,method,expected_size,expected_mime,expected_sha256,display_name,selection_source,expires_at,created_at,consumed_at)
    VALUES($1,$2,$3,$4,1,'device-consent-v1',$5,'PUT',10,'image/png',$6,'file.png','android_document_picker',now()-interval '2 minutes',now()-interval '10 minutes',$7)`;
  await database.query(insertIntent,[expiredId,ids.accountId,ids.deviceId,grant.id,'device-files/expired', 'a'.repeat(64),null]);
  await database.query(insertIntent,[consumedId,ids.accountId,ids.deviceId,grant.id,'device-files/consumed', 'b'.repeat(64),new Date()]);
  const deletedKeys=[];
  const quarantineKeys=[];
  const deletionExpiries=[];
  assert.equal(await processExpiredUploadIntentCleanup(repository,{async deleteObjectKey({objectKey,uploadUrlExpiresAt}){deletedKeys.push(objectKey);deletionExpiries.push(uploadUrlExpiresAt);},async deleteQuarantineObjects({objectKey}){quarantineKeys.push(objectKey);}},'sweeper',new Date()),1);
  assert.deepEqual(deletedKeys,['device-files/expired']);
  assert.deepEqual(quarantineKeys,['device-files/expired']);
  assert.equal(deletionExpiries.length,1);
  const remaining=await database.query('SELECT id FROM devicecontrol.upload_intents WHERE account_id=$1',[ids.accountId]);
  assert.deepEqual(remaining.rows.map((row)=>row.id),[consumedId]);
  assert.equal((await database.query('SELECT status FROM devicecontrol.accounts WHERE id=$1',[ids.accountId])).rows[0].status,'active');
});

test('expired upload cleanup rechecks consumed state under the intent lock before deleting storage', async (t) => {
  const { database, repository } = await fixture(t);
  const ids = await seedAccount(database);
  const grant=(await database.query("SELECT id FROM devicecontrol.capability_grants WHERE device_id=$1 AND capability='user_selected_files'",[ids.deviceId])).rows[0];
  const intentId=randomUUID();
  await database.query(`INSERT INTO devicecontrol.upload_intents(id,account_id,device_id,capability_grant_id,expected_grant_version,expected_consent_version,object_key,method,expected_size,expected_mime,expected_sha256,display_name,selection_source,expires_at,created_at)
    VALUES($1,$2,$3,$4,1,'device-consent-v1','device-files/race','PUT',10,'image/png',$5,'race.png','android_document_picker',now()-interval '2 minutes',now()-interval '10 minutes')`,
  [intentId,ids.accountId,ids.deviceId,grant.id,'c'.repeat(64)]);
  const candidate=(await repository.listExpiredUploadIntents({now:new Date()}))[0];
  assert.equal(candidate.id,intentId);
  await database.query('UPDATE devicecontrol.upload_intents SET consumed_at=now() WHERE id=$1',[intentId]);
  await database.query(`INSERT INTO devicecontrol.user_files(id,account_id,device_id,object_key,object_version_id,display_name,mime_type,size_bytes,sha256,upload_url_expires_at,scan_status,scanner_version,scanned_at,created_at)
    VALUES($1,$2,$3,'device-files/race','version-1','race.png','image/png',10,$4,now()-interval '2 minutes','clean','test-scanner',now(),now())`,
  [intentId,ids.accountId,ids.deviceId,'c'.repeat(64)]);
  let storageDeletes=0;
  const result=await repository.cleanupExpiredUploadIntentAtomically({
    accountId:ids.accountId,intentId,objectKey:candidate.object_key,workerId:'sweeper',now:new Date(),
    async cleanupStorage(){storageDeletes++;},
  });
  assert.deepEqual(result,{status:'consumed'});
  assert.equal(storageDeletes,0);
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.user_files WHERE id=$1 AND deleted_at IS NULL',[intentId])).rows[0].count,1);
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.upload_intents WHERE id=$1',[intentId])).rows[0].count,1);
});

test('privacy retention enforces server-received windows and keeps the latest installed-app snapshot', async (t) => {
  const { database, repository } = await fixture(t);
  const ids = await seedAccount(database);
  const now = new Date();
  const daysAgo = (days) => new Date(now.getTime() - days * 86400000);
  const secondDeviceId = randomUUID();
  await database.query("INSERT INTO devicecontrol.devices(id,account_id,installation_id,label,status) VALUES($1,$2,$3,'Retention device','active')", [secondDeviceId, ids.accountId, randomUUID()]);

  await database.query(`INSERT INTO devicecontrol.location_samples(id,device_id,event_id,sequence,latitude,longitude,accuracy_m,observed_at,received_at)
    VALUES($1,$2,$3,1,1,2,5,$4,$4),($5,$2,$6,2,3,4,5,$7,$7)`,
  [randomUUID(), ids.deviceId, randomUUID(), daysAgo(8), randomUUID(), randomUUID(), daysAgo(6)]);
  await database.query(`INSERT INTO devicecontrol.notification_metadata_events(id,device_id,event_id,sequence,package_name,category,posted_at,received_at)
    VALUES($1,$2,$3,1,'com.example.app','message',$4,$4),($5,$2,$6,2,'com.example.app','message',$7,$7)`,
  [randomUUID(), ids.deviceId, randomUUID(), daysAgo(31), randomUUID(), randomUUID(), daysAgo(29)]);
  await database.query(`INSERT INTO devicecontrol.device_snapshots(id,device_id,request_id,sequence,observed_at,received_at,battery_percent,charging,network_transport,app_health)
    VALUES($1,$2,$3,1,$4,$4,50,false,'wifi','healthy'),($5,$2,$6,2,$7,$7,60,true,'wifi','healthy')`,
  [randomUUID(), ids.deviceId, randomUUID(), daysAgo(40), randomUUID(), randomUUID(), daysAgo(20)]);
  await database.query(`INSERT INTO devicecontrol.device_snapshots(id,device_id,request_id,sequence,observed_at,received_at,battery_percent,charging,network_transport,app_health)
    VALUES($1,$2,$3,1,$4,$4,50,false,'wifi','healthy'),($5,$2,$6,2,$7,$7,60,true,'wifi','healthy')`,
  [randomUUID(), secondDeviceId, randomUUID(), daysAgo(40), randomUUID(), randomUUID(), daysAgo(35)]);
  await database.query(`INSERT INTO devicecontrol.device_events(id,device_id,event_id,sequence,event_type,capability,occurred_at,received_at,safe_metadata)
    VALUES($1,$2,$3,1,'sync_succeeded','device_health',$4,$4,'{}'::jsonb),($5,$2,$6,2,'sync_succeeded','device_health',$7,$7,'{}'::jsonb)`,
  [randomUUID(), ids.deviceId, randomUUID(), daysAgo(91), randomUUID(), randomUUID(), daysAgo(89)]);
  await database.query(`INSERT INTO devicecontrol.enrollment_challenges(id,account_id,label,challenge_hash,approval_code_verifier,expires_at,created_at)
    VALUES($1,$2,'expired',$3,$4,$5,$6),($7,$2,'recent',$8,$9,$10,$11)`,
  [randomUUID(), ids.accountId, 'a'.repeat(64), 'b'.repeat(64), daysAgo(31), daysAgo(40), randomUUID(), 'c'.repeat(64), 'd'.repeat(64), daysAgo(29), daysAgo(40)]);

  const snapshots = [
    { deviceId: ids.deviceId, sequence: 1, receivedAt: daysAgo(40) },
    { deviceId: ids.deviceId, sequence: 2, receivedAt: daysAgo(20) },
    { deviceId: secondDeviceId, sequence: 1, receivedAt: daysAgo(40) },
    { deviceId: secondDeviceId, sequence: 2, receivedAt: daysAgo(35) },
  ];
  for (const snapshot of snapshots) {
    const snapshotId = randomUUID();
    await database.query('INSERT INTO devicecontrol.installed_app_snapshots(id,device_id,sequence,captured_at,received_at) VALUES($1,$2,$3,$4,$4)', [snapshotId, snapshot.deviceId, snapshot.sequence, snapshot.receivedAt]);
    await database.query("INSERT INTO devicecontrol.installed_app_records(snapshot_id,package_name,label,system_app) VALUES($1,'com.example.app','Example',false)", [snapshotId]);
  }

  const beforeCleanup = await repository.buildAccountExportSnapshot({ accountId: ids.accountId });
  assert.equal(beforeCleanup.notificationMetadata.length, 0, 'notification metadata is withheld when no current consent gate exists');
  assert.equal(beforeCleanup.deviceHealthSnapshots.length, 0, 'health snapshots are withheld until the current notice is accepted');
  assert.equal(beforeCleanup.events.length, 0);
  for (const excluded of ['locationSamples','installedAppSnapshots','files','devicePermissionStates']) {
    assert.equal(excluded in beforeCleanup,false,`product exports must omit legacy ${excluded}`);
  }
  await database.query("UPDATE devicecontrol.devices SET privacy_notice_version='privacy-notice-v3',privacy_notice_accepted_at=now() WHERE id=$1",[ids.deviceId]);
  await database.query("INSERT INTO devicecontrol.capability_grants(id,device_id,capability,enabled,version,grant_version,granted_by_user_id) VALUES($1,$2,'selected_notification_metadata',true,1,'owner-grant-v1',$3)",[randomUUID(),ids.deviceId,ids.ownerId]);
  await database.query("INSERT INTO devicecontrol.device_consent_receipts(device_id,capability,consent_version,enabled,state_version,os_permission_state,user_action_at,received_at) VALUES($1,'selected_notification_metadata','notification-metadata-v2',true,1,'granted',now(),now())",[ids.deviceId]);
  await database.query("INSERT INTO devicecontrol.notification_app_allowlists(device_id,packages,version,grant_version) VALUES($1,jsonb_build_array('com.example.app'::text),1,'notification-metadata-v2')",[ids.deviceId]);
  const notificationHistory=await repository.listNotificationMetadata({ accountId: ids.accountId, deviceId: ids.deviceId, approvedPackages:['com.example.app'] });
  assert.equal(notificationHistory.authorized,true);
  assert.equal(notificationHistory.items.length,1);
  const activeAllowlist=await repository.getNotificationAppAllowlist({accountId:ids.accountId,deviceId:ids.deviceId});
  assert.equal(activeAllowlist.eventCount,1);
  assert.ok(activeAllowlist.lastNotificationAt);
  await database.query("UPDATE devicecontrol.device_consent_receipts SET consent_version='notification-metadata-v1' WHERE device_id=$1 AND capability='selected_notification_metadata'",[ids.deviceId]);
  const staleConsentHistory=await repository.listNotificationMetadata({accountId:ids.accountId,deviceId:ids.deviceId});
  assert.equal(staleConsentHistory.authorized,false,'v1 notification consent cannot authorize the stricter v2 collection scope');
  await database.query("UPDATE devicecontrol.device_consent_receipts SET consent_version='notification-metadata-v2' WHERE device_id=$1 AND capability='selected_notification_metadata'",[ids.deviceId]);
  const activeExport=await repository.buildAccountExportSnapshot({accountId:ids.accountId});
  assert.equal(activeExport.deviceHealthSnapshots.length,1);
  assert.equal(activeExport.events.length,1);
  assert.equal(activeExport.notificationMetadata.length,1);
  assert.equal(activeExport.notificationAllowlists.length,1);
  for (const excluded of ['locationSamples','installedAppSnapshots','files','devicePermissionStates']) {
    assert.equal(excluded in activeExport,false,`product exports must omit legacy ${excluded}`);
  }
  await database.query("UPDATE devicecontrol.notification_app_allowlists SET grant_version='notification-metadata-v1' WHERE device_id=$1",[ids.deviceId]);
  const staleAllowlistHistory=await repository.listNotificationMetadata({accountId:ids.accountId,deviceId:ids.deviceId,approvedPackages:['com.example.app']});
  assert.equal(staleAllowlistHistory.authorized,false,'stale allowlist versions cannot authorize historical notification metadata');
  const staleAllowlist=await repository.getNotificationAppAllowlist({accountId:ids.accountId,deviceId:ids.deviceId});
  assert.equal('eventCount' in staleAllowlist,false,'stale allowlist versions cannot expose aggregate metadata');
  assert.deepEqual((await repository.buildAccountExportSnapshot({accountId:ids.accountId})).notificationMetadata,[]);
  await database.query("UPDATE devicecontrol.notification_app_allowlists SET grant_version='notification-metadata-v2' WHERE device_id=$1",[ids.deviceId]);
  const unapprovedPackageHistory=await repository.listNotificationMetadata({accountId:ids.accountId,deviceId:ids.deviceId,approvedPackages:[]});
  assert.equal(unapprovedPackageHistory.authorized,false,'an empty current package approval list must not expose historical notification metadata');
  const exportRequest=await repository.createDataRequest({accountId:ids.accountId,userId:ids.ownerId,type:'export'});
  const exportJob=await repository.claimDataRequestJob({workerId:'notification-export-worker'});
  const legacyArtifactPayload={
    ...activeExport,
    locationSamples:[{device_id:ids.deviceId,latitude:1,longitude:2}],
    installedAppSnapshots:[{device_id:ids.deviceId,packages:[{packageName:'com.legacy.app'}]}],
    files:[{device_id:ids.deviceId,display_name:'legacy.txt'}],
    devicePermissionStates:[{device_id:ids.deviceId,permission_key:'ACCESS_FINE_LOCATION',state:'granted'}],
    fileContentDelivery:'legacy download URLs',
    capabilityGrants:[...activeExport.capabilityGrants,{device_id:ids.deviceId,capability:'location',enabled:true}],
    deviceConsents:[...activeExport.deviceConsents,{device_id:ids.deviceId,capability:'installed_app_inventory',enabled:true}],
    events:[...activeExport.events,{device_id:ids.deviceId,capability:'location',event_type:'location_sample'}],
  };
  await repository.completeExportJob({job:exportJob,payload:legacyArtifactPayload});
  await database.query("UPDATE devicecontrol.device_consent_receipts SET enabled=false,state_version=state_version+1 WHERE device_id=$1 AND capability='selected_notification_metadata'",[ids.deviceId]);
  const revokedAllowlist=await repository.getNotificationAppAllowlist({accountId:ids.accountId,deviceId:ids.deviceId});
  assert.deepEqual(revokedAllowlist.packages,['com.example.app'],'allowlist configuration remains available for owner regrant');
  assert.equal('eventCount' in revokedAllowlist,false);
  assert.equal('lastNotificationAt' in revokedAllowlist,false);
  const revokedExport=await repository.buildAccountExportSnapshot({accountId:ids.accountId});
  assert.deepEqual(revokedExport.notificationMetadata,[]);
  assert.deepEqual(revokedExport.notificationAllowlists,[]);
  const downloadedExport=await repository.getDataRequestArtifact({accountId:ids.accountId,requestId:exportRequest.id});
  assert.deepEqual(downloadedExport.payload.notificationMetadata,[],'an already-generated export is filtered again at download time');
  assert.deepEqual(downloadedExport.payload.notificationAllowlists,[]);
  assert.equal(downloadedExport.payload.deviceHealthSnapshots.length,1,'still-authorized health history remains available');
  assert.deepEqual(downloadedExport.payload.installedAppSnapshots,[]);
  assert.deepEqual(downloadedExport.payload.locationSamples,[]);
  assert.deepEqual(downloadedExport.payload.files,[]);
  assert.deepEqual(downloadedExport.payload.devicePermissionStates,[]);
  assert.equal('fileContentDelivery' in downloadedExport.payload,false);
  assert.equal(downloadedExport.payload.capabilityGrants.some((row)=>row.capability==='location'),false);
  assert.equal(downloadedExport.payload.deviceConsents.some((row)=>row.capability==='installed_app_inventory'),false);
  assert.equal(downloadedExport.payload.events.some((row)=>row.capability==='location'),false);
  await database.query("UPDATE devicecontrol.device_consent_receipts SET enabled=false,state_version=state_version+1 WHERE device_id=$1 AND capability='device_health'",[ids.deviceId]);
  const revokedHealthExport=await repository.buildAccountExportSnapshot({accountId:ids.accountId});
  assert.deepEqual(revokedHealthExport.deviceHealthSnapshots,[]);
  const downloadedAfterHealthRevoke=await repository.getDataRequestArtifact({accountId:ids.accountId,requestId:exportRequest.id});
  assert.deepEqual(downloadedAfterHealthRevoke.payload.deviceHealthSnapshots,[],'already-generated health data is filtered after health consent withdrawal');
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.notification_metadata_events WHERE device_id=$1',[ids.deviceId])).rows[0].count,2,'revocation does not delete retained notification rows');
  assert.equal((await repository.listLocationSamples({ accountId: ids.accountId, deviceId: ids.deviceId })).items.length, 1);
  assert.equal((await repository.listDeviceEvents({ accountId: ids.accountId, deviceId: ids.deviceId })).items.length, 1);

  await repository.reapExhaustedJobs({ now });
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.location_samples WHERE device_id=$1', [ids.deviceId])).rows[0].count, 1);
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.notification_metadata_events WHERE device_id=$1', [ids.deviceId])).rows[0].count, 1);
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.device_snapshots')).rows[0].count, 2);
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.device_events WHERE device_id=$1', [ids.deviceId])).rows[0].count, 1);
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.enrollment_challenges WHERE account_id=$1', [ids.accountId])).rows[0].count, 1);
  const retainedSnapshots = await database.query('SELECT device_id,sequence FROM devicecontrol.installed_app_snapshots ORDER BY device_id,sequence');
  assert.deepEqual(retainedSnapshots.rows.map((row) => [row.device_id, row.sequence]), [[ids.deviceId, 2], [secondDeviceId, 2]].sort(([a], [b]) => a.localeCompare(b)));
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.installed_app_records')).rows[0].count, 2);
});

test('operator recovery requeues only terminal failures and preserves the account deletion lock', async (t) => {
  const { database, repository } = await fixture(t);
  const ids = await seedAccount(database);
  const request = await repository.createDataRequest({ accountId: ids.accountId, userId: ids.ownerId, type: 'delete' });
  await database.query("UPDATE devicecontrol.data_request_jobs SET status='failed',attempts=max_attempts,last_error_code='storage_unavailable',locked_at=NULL,locked_by=NULL WHERE data_request_id=$1", [request.id]);
  await database.query("UPDATE devicecontrol.data_requests SET status='failed' WHERE id=$1", [request.id]);

  const result = await repository.requeueFailedDataRequestAtomically({
    requestId: request.id, operatorId: 'ops-oncall', reasonCode: 'storage_credentials_restored',
  });
  assert.equal(result.status, 'requeued');
  const job = await database.query('SELECT status,attempts,last_error_code,completed_at FROM devicecontrol.data_request_jobs WHERE data_request_id=$1', [request.id]);
  const dataRequest = await database.query('SELECT status,completed_at FROM devicecontrol.data_requests WHERE id=$1', [request.id]);
  const account = await database.query('SELECT deletion_requested_at,status FROM devicecontrol.accounts WHERE id=$1', [ids.accountId]);
  assert.deepEqual(job.rows[0], { status: 'pending', attempts: 0, last_error_code: null, completed_at: null });
  assert.deepEqual(dataRequest.rows[0], { status: 'pending', completed_at: null });
  assert.ok(account.rows[0].deletion_requested_at);
  assert.equal(account.rows[0].status, 'active');
  const audit = await database.query("SELECT actor_id,action,outcome,safe_metadata FROM devicecontrol.security_audit_events WHERE account_id=$1 AND action='data_request.requeued'", [ids.accountId]);
  assert.equal(audit.rows[0].actor_id, 'ops-oncall');
  assert.equal(audit.rows[0].outcome, 'accepted');
  assert.equal(audit.rows[0].safe_metadata.reason_code, 'storage_credentials_restored');
});

test('account deletion removes enrollment challenges and rate-limit buckets even when no device was enrolled', async (t) => {
  const { database, repository } = await fixture(t);
  const accountId = randomUUID();
  const ownerId = 'zero-device-owner';
  await database.query('INSERT INTO devicecontrol.accounts(id,name) VALUES($1,$2)', [accountId, 'No device account']);
  await database.query("INSERT INTO devicecontrol.account_members(account_id,user_id,role) VALUES($1,$2,'owner')", [accountId, ownerId]);
  await database.query(`INSERT INTO devicecontrol.enrollment_challenges(id,account_id,label,challenge_hash,approval_code_verifier,expires_at)
    VALUES($1,$2,'pending device',$3,$4,now()+interval '10 minutes')`, [randomUUID(), accountId, 'a'.repeat(64), 'b'.repeat(64)]);
  await database.query("INSERT INTO devicecontrol.rate_limit_buckets(bucket_key,window_started_at,count,expires_at) VALUES($1,now(),1,now()+interval '1 minute'),($2,now(),1,now()+interval '1 minute'),($3,now(),1,now()+interval '1 minute')",
    ['device:' + accountId + ':POST:/v1/enrollments:127.0.0.1', 'owner:' + accountId + ':POST:/v1/owner/data-requests:127.0.0.1', 'user:' + accountId + ':POST:/v1/owner/data-requests:127.0.0.1']);
  await repository.createDataRequest({ accountId, userId: ownerId, type: 'delete' });
  const job = await repository.claimDataRequestJob({ workerId: 'zero-device-delete-worker' });
  await repository.completeDeleteJob({ job });
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.enrollment_challenges WHERE account_id=$1', [accountId])).rows[0].count, 0);
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.rate_limit_buckets WHERE bucket_key LIKE ANY($1::text[])', [[ 'device:' + accountId + ':%', 'owner:' + accountId + ':%', 'user:' + accountId + ':%' ]])).rows[0].count, 0);
  assert.equal((await database.query('SELECT status FROM devicecontrol.accounts WHERE id=$1', [accountId])).rows[0].status, 'deleted');
});

test('legacy file without trusted upload expiry reaches bounded terminal failure instead of retrying forever', async (t) => {
  const { database, repository } = await fixture(t);
  const ids = await seedAccount(database);
  await database.query(`INSERT INTO devicecontrol.user_files(id,account_id,device_id,object_key,object_version_id,display_name,mime_type,size_bytes,sha256,scan_status,scanner_version,scanned_at,created_at)
    VALUES($1,$2,$3,'device-files/legacy-unknown','legacy-version','legacy.txt','text/plain',4,$4,'clean','ClamAV 1.4',now(),now())`, [randomUUID(), ids.accountId, ids.deviceId, 'f'.repeat(64)]);
  const request = await repository.createDataRequest({ accountId: ids.accountId, userId: ids.ownerId, type: 'delete' });
  const storage = { async deleteObjectKey() { throw new Error('must not delete without a trusted expiry'); }, async deleteQuarantineObjects() { throw new Error('must not delete quarantine without a trusted expiry'); } };
  for (let attempt = 0; attempt < 5; attempt++) {
    await processOneDataRequest(repository, 'legacy-expiry-worker', new Date(Date.now() + 3600000 * (attempt + 1)), storage);
  }
  const job = await database.query('SELECT status,attempts,last_error_code FROM devicecontrol.data_request_jobs WHERE data_request_id=$1', [request.id]);
  const dataRequest = await repository.getDataRequestStatus({ accountId: ids.accountId, requestId: request.id });
  assert.deepEqual(job.rows[0], { status: 'failed', attempts: 5, last_error_code: 'upload_url_expiry_unknown' });
  assert.equal(dataRequest.status, 'failed');
  assert.equal((await database.query('SELECT deleted_at FROM devicecontrol.user_files WHERE account_id=$1', [ids.accountId])).rows[0].deleted_at, null);
});

test('operator recovery cannot requeue an export after account deletion has been requested', async (t) => {
  const { database, repository } = await fixture(t);
  const ids = await seedAccount(database);
  const exportRequest = await repository.createDataRequest({ accountId: ids.accountId, userId: ids.ownerId, type: 'export' });
  await repository.createDataRequest({ accountId: ids.accountId, userId: ids.ownerId, type: 'delete' });
  const result = await repository.requeueFailedDataRequestAtomically({
    requestId: exportRequest.id, operatorId: 'ops-oncall', reasonCode: 'operator_review',
  });
  assert.equal(result.status, 'account_deletion_requested');
  const job = await database.query('SELECT status FROM devicecontrol.data_request_jobs WHERE data_request_id=$1', [exportRequest.id]);
  assert.equal(job.rows[0].status, 'failed');
});

test('data request history uses stable keyset pagination for equal timestamps', async (t) => {
  const { database, repository } = await fixture(t);
  const ids = await seedAccount(database);
  const requestedAt = new Date();
  const requestIds = Array.from({ length: 5 }, () => randomUUID());
  for (const id of requestIds) {
    await database.query(`INSERT INTO devicecontrol.data_requests(id,account_id,request_type,status,requested_by_user_id,requested_at,completed_at)
      VALUES($1,$2,'export','completed',$3,$4,$4)`, [id, ids.accountId, ids.ownerId, requestedAt]);
  }
  const expected = [...requestIds].sort().reverse();
  const first = await repository.listDataRequests({ accountId: ids.accountId, limit: 2 });
  const second = await repository.listDataRequests({ accountId: ids.accountId, limit: 2, cursor: first.nextCursor });
  const third = await repository.listDataRequests({ accountId: ids.accountId, limit: 2, cursor: second.nextCursor });
  assert.deepEqual(first.items.map((row) => row.id), expected.slice(0, 2));
  assert.deepEqual(second.items.map((row) => row.id), expected.slice(2, 4));
  assert.deepEqual(third.items.map((row) => row.id), expected.slice(4));
  assert.ok(first.nextCursor);
  assert.ok(second.nextCursor);
  assert.equal(third.nextCursor, null);
  await assert.rejects(() => repository.listDataRequests({ accountId: ids.accountId, cursor: 'not-a-cursor' }), (error) => error.status === 400 && error.code === 'invalid_cursor');
});

test('owner collection pause is versioned, audited and enforced before device data writes', async (t) => {
  const { database, repository } = await fixture(t);
  const ids = await seedAccount(database);
  await database.query("INSERT INTO devicecontrol.account_members(account_id,user_id,role) VALUES($1,'integration-admin','admin')", [ids.accountId]);
  const initial = await repository.getAccountCollectionSettings({ accountId: ids.accountId });
  assert.equal(initial.collectionPaused, false);
  assert.equal(initial.version, 0);
  assert.equal((await repository.setAccountCollectionPauseAtomically({ accountId: ids.accountId, userId: 'integration-admin', collectionPaused: true, expectedVersion: 0 })).status, 'forbidden');

  const paused = await repository.setAccountCollectionPauseAtomically({ accountId: ids.accountId, userId: ids.ownerId, collectionPaused: true, expectedVersion: 0 });
  assert.equal(paused.status, 'updated');
  assert.equal(paused.collectionPaused, true);
  assert.equal(paused.version, 1);
  const gate = await repository.getCapabilityGate({ accountId: ids.accountId, deviceId: ids.deviceId, capability: 'device_health' });
  assert.equal(gate.accountPaused, true);
  const heartbeat = await repository.updateDeviceHeartbeat({ accountId: ids.accountId, deviceId: ids.deviceId,
    health: { requestId: randomUUID(), sequence: 1, observedAt: new Date().toISOString(), batteryPercent: 70, charging: false }, receivedAt: new Date() });
  assert.equal(heartbeat.status, 'paused');
  const event = await repository.acceptEventAtomically({ accountId: ids.accountId, deviceId: ids.deviceId, eventId: randomUUID(), sequence: 1,
    eventType: 'sync_succeeded', capability: 'device_health', occurredAt: new Date(), receivedAt: new Date(), metadata: {} });
  assert.equal(event.status, 'paused');
  assert.equal((await repository.saveInstalledAppSnapshotAtomically({ accountId: ids.accountId, deviceId: ids.deviceId, snapshot: {}, expectedGrantVersion: 0, expectedConsentVersion: 0, receivedAt: new Date() })).status, 'paused');
  assert.equal((await repository.ingestLocationSampleAtomically({ accountId: ids.accountId, deviceId: ids.deviceId, sample: {}, expectedGrantVersion: 0, expectedConsentVersion: 0, receivedAt: new Date(), id: randomUUID() })).status, 'paused');
  assert.equal((await repository.ingestNotificationMetadataAtomically({ accountId: ids.accountId, deviceId: ids.deviceId, events: [], expectedGrantVersion: 0, expectedConsentVersion: 0, expectedAllowlistVersion: 0, receivedAt: new Date() })).status, 'paused');
  await assert.rejects(repository.createUploadIntentAtomically({ accountId: ids.accountId, deviceId: ids.deviceId }), { code: 'account_collection_paused' });
  assert.equal((await repository.completeUploadIntentAtomically({ accountId: ids.accountId })).status, 'paused');
  assert.equal((await repository.updateDeviceConsent({ accountId: ids.accountId, deviceId: ids.deviceId, capability: 'device_health', update: { enabled: true, expectedVersion: 0 }, receivedAt: new Date() })).status, 'paused');
  assert.equal((await repository.updateDeviceConsent({ accountId: ids.accountId, deviceId: ids.deviceId, capability: 'device_health', update: { enabled: false, consentVersion: 'device-consent-v1', osPermissionState: 'not_required', userActionAt: new Date().toISOString() }, receivedAt: new Date() })).status, 'updated');
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.device_snapshots WHERE device_id=$1', [ids.deviceId])).rows[0].count, 0);
  assert.equal((await database.query('SELECT count(*)::int AS count FROM devicecontrol.device_events WHERE device_id=$1', [ids.deviceId])).rows[0].count, 0);

  const stale = await repository.setAccountCollectionPauseAtomically({ accountId: ids.accountId, userId: ids.ownerId, collectionPaused: false, expectedVersion: 0 });
  assert.equal(stale.status, 'stale');
  assert.equal(stale.collectionPaused, true);
  const resumed = await repository.setAccountCollectionPauseAtomically({ accountId: ids.accountId, userId: ids.ownerId, collectionPaused: false, expectedVersion: 1 });
  assert.equal(resumed.status, 'updated');
  assert.equal(resumed.collectionPaused, false);
  assert.equal(resumed.version, 2);
  const audit = await database.query("SELECT action,outcome FROM devicecontrol.security_audit_events WHERE account_id=$1 AND action IN ('account.collection_paused','account.collection_resumed') ORDER BY action", [ids.accountId]);
  assert.deepEqual(audit.rows.map((row) => [row.action, row.outcome]), [['account.collection_paused', 'success'], ['account.collection_resumed', 'success']]);
  await database.query('UPDATE devicecontrol.accounts SET deletion_requested_at=now() WHERE id=$1', [ids.accountId]);
  assert.equal((await repository.setAccountCollectionPauseAtomically({ accountId: ids.accountId, userId: ids.ownerId, collectionPaused: true, expectedVersion: 2 })).status, 'deletion_requested');
  assert.equal((await repository.setAccountCollectionPauseAtomically({ accountId: ids.accountId, userId: ids.ownerId, collectionPaused: false, expectedVersion: 2 })).status, 'deletion_requested');
  const afterDeletionRequest = await repository.getAccountCollectionSettings({ accountId: ids.accountId });
  assert.equal(afterDeletionRequest.version, 2);
  assert.equal(afterDeletionRequest.collectionPaused, false);
});

test('delete request immediately locks the account, revokes devices and blocks new enrollment, upload and export', async (t) => {
  const { database, repository } = await fixture(t);
  const ids = await seedAccount(database);
  const credentials = await issueDeviceCredentials({ accountId: ids.accountId, deviceId: ids.deviceId, repository });
  assert.ok(await repository.findCredentialByAccessTokenHash(hashOpaqueToken(credentials.accessToken)));
  const request = await repository.createDataRequest({ accountId: ids.accountId, userId: ids.ownerId, type: 'delete' });
  const account = await database.query('SELECT deletion_requested_at FROM devicecontrol.accounts WHERE id=$1', [ids.accountId]);
  const device = await database.query('SELECT status,credential_generation FROM devicecontrol.devices WHERE id=$1', [ids.deviceId]);
  assert.ok(account.rows[0].deletion_requested_at);
  assert.equal(device.rows[0].status, 'revoked');
  assert.ok(device.rows[0].credential_generation > 1);
  assert.equal(await repository.findCredentialByAccessTokenHash(hashOpaqueToken(credentials.accessToken)), null);
  assert.equal((await database.query("SELECT count(*)::int AS count FROM devicecontrol.capability_grants WHERE device_id=$1 AND enabled=true", [ids.deviceId])).rows[0].count, 0);
  assert.equal((await database.query("SELECT count(*)::int AS count FROM devicecontrol.device_consent_receipts WHERE device_id=$1 AND enabled=true", [ids.deviceId])).rows[0].count, 0);
  await assert.rejects(repository.createDataRequest({ accountId: ids.accountId, userId: ids.ownerId, type: 'export' }), { code: 'account_deletion_requested' });
  await assert.rejects(repository.createEnrollmentChallengeAtomically({
    id: randomUUID(), accountId: ids.accountId, label: 'blocked', challengeHash: 'a'.repeat(64),
    approvalCodeVerifier: 'b'.repeat(64), expiresAt: new Date(Date.now()+60000),
    attemptLimit: 5, createdAt: new Date(),
  }), { code: 'account_deletion_requested' });
  await assert.rejects(repository.createUploadIntentAtomically({
    id: randomUUID(), accountId: ids.accountId, deviceId: ids.deviceId, capabilityGrantId: randomUUID(),
    expectedGrantVersion: 1, expectedConsentVersion: 'device-consent-v1', objectKey: 'device-files/blocked',
    method: 'PUT', expectedSizeBytes: 10, expectedMimeType: 'image/png', expectedSha256: 'e'.repeat(64),
    displayName: 'blocked.png', selectionSource: 'android_document_picker',
    expiresAt: new Date(Date.now()+60000), createdAt: new Date(),
  }), { code: 'account_deletion_requested' });
  assert.equal((await repository.getDataRequestStatus({ accountId: ids.accountId, requestId: request.id })).status, 'pending');
});

test('password-authenticated Android enrollment is atomic, owner-scoped and rotates an existing installation family',async(t)=>{
  const {database,repository}=await fixture(t);const accountId=randomUUID(),installationId=randomUUID(),userId='password-owner';
  await database.query('INSERT INTO devicecontrol.accounts(id,name) VALUES($1,$2)',[accountId,'Private owner']);
  await database.query("INSERT INTO devicecontrol.account_members(account_id,user_id,role) VALUES($1,$2,'owner')",[accountId,userId]);
  const createInput={accountId,userId,installationId,label:'My phone',deviceInfo:{manufacturer:'Google',model:'Pixel',androidVersion:'15',androidSdk:35,appVersion:'1.0.0'},consentVersion:'device-consent-v1',privacyNoticeVersion:'privacy-notice-v3',privacyNoticeAcceptedAt:new Date().toISOString(),requiredPrivacyNoticeVersion:'privacy-notice-v3',now:new Date().toISOString(),credential:{familyId:randomUUID(),accessTokenHash:'1'.repeat(64),refreshTokenHash:'2'.repeat(64),accessExpiresAt:new Date(Date.now()+300000),refreshExpiresAt:new Date(Date.now()+86400000)}};
  assert.equal((await repository.enrollPasswordAuthenticatedDeviceAtomically({...createInput,privacyNoticeVersion:'privacy-notice-v0'})).status,'privacy_notice_required');
  const first=await repository.enrollPasswordAuthenticatedDeviceAtomically(createInput);assert.equal(first.status,'enrolled');
  const firstCredential=await database.query('SELECT c.id,c.family_id,c.generation FROM devicecontrol.device_credentials c WHERE c.device_id=$1',[first.deviceId]);assert.equal(firstCredential.rowCount,1);
  await database.query("UPDATE devicecontrol.device_consent_receipts SET enabled=true,state_version=1,os_permission_state='not_required' WHERE device_id=$1 AND capability='device_health'",[first.deviceId]);
  const secondNow=new Date(Date.parse(createInput.now)+60000).toISOString();
  const second=await repository.enrollPasswordAuthenticatedDeviceAtomically({...createInput,now:secondNow,privacyNoticeAcceptedAt:secondNow,label:'Renamed phone',credential:{...createInput.credential,familyId:randomUUID(),accessTokenHash:'3'.repeat(64),refreshTokenHash:'4'.repeat(64)}});
  assert.equal(second.deviceId,first.deviceId);
  const receiptAfterReenrollment=await database.query('SELECT privacy_notice_version,privacy_notice_accepted_at FROM devicecontrol.devices WHERE id=$1',[first.deviceId]);
  assert.equal(receiptAfterReenrollment.rows[0].privacy_notice_version,'privacy-notice-v3');
  assert.equal(new Date(receiptAfterReenrollment.rows[0].privacy_notice_accepted_at).toISOString(),createInput.now);
  assert.equal((await database.query("SELECT count(*)::int AS count FROM devicecontrol.security_audit_events WHERE account_id=$1 AND action='device.privacy_notice.accepted'",[accountId])).rows[0].count,1);
  const consentAfterReenrollment=await database.query("SELECT enabled,state_version,os_permission_state FROM devicecontrol.device_consent_receipts WHERE device_id=$1 AND capability='device_health'",[first.deviceId]);
  assert.deepEqual(consentAfterReenrollment.rows[0],{enabled:false,state_version:2,os_permission_state:'unknown'});
  const families=await database.query('SELECT status FROM devicecontrol.device_credential_families WHERE device_id=$1 ORDER BY created_at',[first.deviceId]);assert.deepEqual(families.rows.map(row=>row.status),['revoked','active']);
  const credentials=await database.query('SELECT count(*)::int AS count FROM devicecontrol.device_credentials WHERE device_id=$1 AND revoked_at IS NULL',[first.deviceId]);assert.equal(credentials.rows[0].count,1);
  await database.query("UPDATE devicecontrol.device_consent_receipts SET enabled=true,state_version=3,os_permission_state='not_required' WHERE device_id=$1 AND capability='device_health'",[first.deviceId]);
  assert.equal((await repository.revokeDeviceAndCredentialFamiliesAtomically({deviceId:first.deviceId,revokedAt:new Date().toISOString()})).status,'revoked');
  const consentAfterRevoke=await database.query("SELECT enabled,state_version,os_permission_state FROM devicecontrol.device_consent_receipts WHERE device_id=$1 AND capability='device_health'",[first.deviceId]);
  assert.deepEqual(consentAfterRevoke.rows[0],{enabled:false,state_version:4,os_permission_state:'unknown'});
  const outsider=await repository.enrollPasswordAuthenticatedDeviceAtomically({...createInput,userId:'not-an-owner',installationId:randomUUID(),credential:{...createInput.credential,familyId:randomUUID(),accessTokenHash:'5'.repeat(64),refreshTokenHash:'6'.repeat(64)}});
  assert.deepEqual(outsider,{status:'unavailable'});
  const thirdNow=new Date(Date.parse(secondNow)+60000).toISOString();
  const third=await repository.enrollPasswordAuthenticatedDeviceAtomically({...createInput,now:thirdNow,privacyNoticeVersion:'privacy-notice-v4',requiredPrivacyNoticeVersion:'privacy-notice-v4',privacyNoticeAcceptedAt:thirdNow,credential:{...createInput.credential,familyId:randomUUID(),accessTokenHash:'6'.repeat(64),refreshTokenHash:'7'.repeat(64)}});
  assert.equal(third.deviceId,first.deviceId);
  const upgradedReceipt=await database.query('SELECT privacy_notice_version,privacy_notice_accepted_at FROM devicecontrol.devices WHERE id=$1',[first.deviceId]);
  assert.equal(upgradedReceipt.rows[0].privacy_notice_version,'privacy-notice-v4');
  assert.equal(new Date(upgradedReceipt.rows[0].privacy_notice_accepted_at).toISOString(),thirdNow);
  assert.equal((await database.query("SELECT count(*)::int AS count FROM devicecontrol.security_audit_events WHERE account_id=$1 AND action='device.privacy_notice.accepted'",[accountId])).rows[0].count,2);
});

test('challenge redemption persists the accepted privacy notice with device credentials in one transaction',async(t)=>{
  const {database,repository}=await fixture(t);
  const accountId=randomUUID(),userId='challenge-owner',installationId=randomUUID(),now=Date.now();
  await database.query('INSERT INTO devicecontrol.accounts(id,name) VALUES($1,$2)',[accountId,'Challenge owner']);
  await database.query("INSERT INTO devicecontrol.account_members(account_id,user_id,role) VALUES($1,$2,'owner')",[accountId,userId]);
  const challenge=await createEnrollmentChallenge({accountId,label:'Challenge phone',repository,now,createChallenge:()=> 'C'.repeat(43),createApprovalCode:()=> '12345678'});
  const result=await redeemEnrollmentChallenge({challenge:challenge.challenge,approvalCode:challenge.approvalCode,installationId,
    deviceInfo:{manufacturer:'Google',model:'Pixel',androidVersion:'15',androidSdk:35,appVersion:'1.0.0'},consentVersion:'device-consent-v1',
    privacyNoticeVersion:'privacy-notice-v3',privacyNoticeAcceptedAt:new Date(now).toISOString(),repository,now});
  const device=await database.query('SELECT privacy_notice_version,privacy_notice_accepted_at FROM devicecontrol.devices WHERE id=$1',[result.deviceId]);
  assert.equal(device.rows[0].privacy_notice_version,'privacy-notice-v3');
  assert.equal(new Date(device.rows[0].privacy_notice_accepted_at).toISOString(),new Date(now).toISOString());
  assert.equal((await database.query("SELECT count(*)::int AS count FROM devicecontrol.security_audit_events WHERE account_id=$1 AND action='device.privacy_notice.accepted'",[accountId])).rows[0].count,1);
});

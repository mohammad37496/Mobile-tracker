import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { PostgresRepository } from './postgres-repository.mjs';

test('battery history clamps the repository query at 3000 and uses the server-received 30-day window/order', async () => {
  let queryText = '';
  let queryParams = [];
  const repository = new PostgresRepository({
    async query(sql, params) { queryText = sql; queryParams = params; return { rows: [] }; },
  });
  await repository.listBatteryHistory({ accountId: 'account', deviceId: 'device', limit: 150 });
  assert.equal(queryParams[5], 150);
  await repository.listBatteryHistory({ accountId: 'account', deviceId: 'device', limit: 5000 });
  assert.equal(queryParams[5], 3000);
  assert.match(queryText, /received_at>=now\(\)-interval '30 days'/);
  assert.match(queryText, /ORDER BY s\.received_at DESC,s\.sequence DESC/);
});

const migration = await readFile(new URL('./migrations/0001_devicecontrol_schema.sql', import.meta.url), 'utf8');

test('keyset pagination preserves PostgreSQL microseconds across device and telemetry pages', async (t) => {
  const database = new PGlite();
  t.after(async () => database.close());
  await database.exec(migration);
  for (const name of ['0002_durable_data_requests.sql', '0003_validate_relations_and_queue_state.sql', '0004_account_deletion_lock.sql', '0005_device_android_version.sql', '0006_rate_limit_expiry_index.sql', '0007_privacy_retention_indexes.sql', '0008_device_health_retention.sql', '0009_account_collection_pause.sql', '0010_upload_pause_generation_and_file_expiry.sql', '0011_device_snapshot_metadata.sql']) {
    await database.exec(await readFile(new URL(`./migrations/${name}`, import.meta.url), 'utf8'));
  }
  await database.exec(await readFile(new URL('./migrations/0014_notification_metadata_lifecycle.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('./migrations/0015_device_privacy_notice_receipts.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('./migrations/0016_account_member_credentials.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('./migrations/0017_device_asset_codes.sql', import.meta.url), 'utf8'));
  await database.exec(await readFile(new URL('./migrations/0018_notification_metadata_approval_policy.sql', import.meta.url), 'utf8'));
  const pool = {
    query: (sql, params = []) => database.query(sql, params),
    async connect() {
      return { query: (sql, params = []) => database.query(sql, params), release() {} };
    },
  };
  const repository = new PostgresRepository(pool);
  const accountId = '00000000-0000-4000-8000-000000000099';
  const createdAt = ['2026-11-28T00:00:00.123100Z', '2026-11-28T00:00:00.123200Z', '2026-11-28T00:00:00.123300Z'];
  await database.query('INSERT INTO devicecontrol.accounts(id,name) VALUES($1,$2)', [accountId, 'Pagination test']);
  for (const [index, [id, installationId]] of [
    ['00000000-0000-4000-8000-000000000001', '10000000-0000-4000-8000-000000000001'],
    ['00000000-0000-4000-8000-000000000002', '10000000-0000-4000-8000-000000000002'],
    ['00000000-0000-4000-8000-000000000003', '10000000-0000-4000-8000-000000000003'],
  ].entries()) {
    await database.query('INSERT INTO devicecontrol.devices(id,account_id,installation_id,label,status,created_at) VALUES($1,$2,$3,$4,\'active\',$5)', [id, accountId, installationId, id, createdAt[index]]);
  }
  const notificationDeviceId = '00000000-0000-4000-8000-000000000001';
  await database.query("UPDATE devicecontrol.devices SET privacy_notice_version='privacy-notice-v3',privacy_notice_accepted_at=now() WHERE id=$1", [notificationDeviceId]);
  await database.query("INSERT INTO devicecontrol.capability_grants(id,device_id,capability,enabled,version,grant_version,granted_by_user_id) VALUES($1,$2,'selected_notification_metadata',true,1,'owner-grant-v1','pagination-owner')", ['70000000-0000-4000-8000-000000000001', notificationDeviceId]);
  await database.query("INSERT INTO devicecontrol.device_consent_receipts(device_id,capability,consent_version,enabled,state_version,os_permission_state,user_action_at,received_at) VALUES($1,'selected_notification_metadata','notification-metadata-v2',true,1,'granted',now(),now())", [notificationDeviceId]);
  await database.query("INSERT INTO devicecontrol.notification_app_allowlists(device_id,packages,version,grant_version) VALUES($1,jsonb_build_array('com.example.visible'::text),1,'notification-metadata-v2')", [notificationDeviceId]);

  const first = await repository.listOwnedDevices({ accountId, limit: 2 });
  assert.deepEqual(first.items.map((device) => device.id), [
    '00000000-0000-4000-8000-000000000003',
    '00000000-0000-4000-8000-000000000002',
  ]);
  assert.equal(typeof first.nextCursor, 'string');
  const second = await repository.listOwnedDevices({ accountId, limit: 2, cursor: first.nextCursor });
  assert.deepEqual(second.items.map((device) => device.id), ['00000000-0000-4000-8000-000000000001']);
  assert.equal(second.nextCursor, null);
  await assert.rejects(repository.listOwnedDevices({ accountId, cursor: 'not-a-valid-cursor' }), { code: 'invalid_cursor', status: 400 });

  const deviceId = '00000000-0000-4000-8000-000000000001';
  for (let index = 1; index <= 3; index++) {
    const timestamp = createdAt[index - 1];
    const id = `00000000-0000-4000-8000-00000000010${index}`;
    const eventId = `10000000-0000-4000-8000-00000000010${index}`;
    await database.query('INSERT INTO devicecontrol.device_events(id,device_id,event_id,sequence,event_type,occurred_at,received_at,safe_metadata) VALUES($1,$2,$3,$4,$5,$6,$6,$7)', [id, deviceId, eventId, index, 'sync_succeeded', timestamp, '{}']);
    await database.query('INSERT INTO devicecontrol.notification_metadata_events(id,device_id,event_id,sequence,package_name,category,posted_at,received_at) VALUES($1,$2,$3,$4,$5,$6,$7,$7)', [
      `20000000-0000-4000-8000-00000000010${index}`, deviceId, `30000000-0000-4000-8000-00000000010${index}`, index, 'com.example.visible', 'message', timestamp,
    ]);
    await database.query('INSERT INTO devicecontrol.location_samples(id,device_id,event_id,sequence,latitude,longitude,accuracy_m,observed_at,received_at) VALUES($1,$2,$3,$4,1,2,3,$5,$5)', [
      `40000000-0000-4000-8000-00000000010${index}`, deviceId, `50000000-0000-4000-8000-00000000010${index}`, index, timestamp,
    ]);
    await database.query(`INSERT INTO devicecontrol.user_files(id,account_id,device_id,object_key,object_version_id,display_name,mime_type,size_bytes,sha256,scan_status,scanner_version,scanned_at,created_at)
      VALUES($1,$2,$3,$4,$5,$6,'text/plain',1,$7,'clean','ClamAV test',$8,$8)`, [
      `60000000-0000-4000-8000-00000000010${index}`, accountId, deviceId, `device-files/pagination-${index}`, `version-${index}`, `file-${index}.txt`, 'a'.repeat(64), timestamp,
    ]);
  }
  for (const [method, key] of [
    ['listDeviceEvents', 'eventId'],
    ['listNotificationMetadata', 'eventId'],
    ['listLocationSamples', 'id'],
    ['listUserFiles', 'id'],
  ]) {
    const paginationOptions={accountId,deviceId,limit:2};
    if(method==='listNotificationMetadata')paginationOptions.approvedPackages=['com.example.visible'];
    const firstPage = await repository[method](paginationOptions);
    assert.equal(firstPage.items.length, 2, `${method} first page`);
    assert.equal(typeof firstPage.nextCursor, 'string', `${method} next cursor`);
    const nextPage = await repository[method]({...paginationOptions,cursor:firstPage.nextCursor});
    assert.equal(nextPage.items.length, 1, `${method} second page`);
    assert.equal(nextPage.nextCursor, null, `${method} terminal cursor`);
    assert.equal(new Set([...firstPage.items, ...nextPage.items].map((item) => item[key])).size, 3, `${method} no skipped/duplicate rows`);
  }
});

test('battery history is bounded to 3,000 rows and ordered by server receipt time', async () => {
  let capturedSql = '';
  let capturedParams = [];
  const repository = new PostgresRepository({
    async query(sql, params) {
      capturedSql = sql;
      capturedParams = params;
      return { rows: [] };
    },
  });
  const accountId = '00000000-0000-4000-8000-000000000099';
  const deviceId = '00000000-0000-4000-8000-000000000001';
  await repository.listBatteryHistory({ accountId, deviceId, limit: 9000 });
  assert.equal(capturedParams[5], 3000);
  assert.match(capturedSql, /received_at>=now\(\)-interval '30 days'/);
  assert.match(capturedSql, /ORDER BY s\.received_at DESC,s\.sequence DESC/);
});

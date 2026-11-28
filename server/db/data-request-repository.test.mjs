import test from 'node:test';
import assert from 'node:assert/strict';
import { DataRequestRepository } from './data-request-repository.mjs';

function fakePool(handler) {
  const statements = [];
  const client = {
    async query(sql, params = []) {
      statements.push({ sql: String(sql).replace(/\s+/g, ' ').trim(), params });
      return handler(String(sql), params);
    },
    release() {},
  };
  return { statements, async connect() { return client; }, async query(sql, params) { return client.query(sql, params); } };
}

test('data request and durable job are committed in the same transaction', async () => {
  const pool = fakePool((sql) => {
    if (sql.includes('SELECT id,deletion_requested_at FROM devicecontrol.accounts')) return { rowCount: 1, rows: [{ id: 'account-1', deletion_requested_at: null }] };
    if (sql.includes('SELECT id,status FROM devicecontrol.data_requests')) return { rowCount: 0, rows: [] };
    return { rowCount: 1, rows: [] };
  });
  const repository = new DataRequestRepository(pool);
  const result = await repository.createDataRequest({ accountId: 'account-1', userId: 'owner-1', type: 'export' });
  assert.equal(result.status, 'pending');
  assert.equal(result.duplicate, false);
  assert.ok(pool.statements.some((s) => s.sql.includes('INSERT INTO devicecontrol.data_requests')));
  assert.ok(pool.statements.some((s) => s.sql.includes('INSERT INTO devicecontrol.data_request_jobs')));
  assert.equal(pool.statements[0].sql, 'BEGIN');
  assert.equal(pool.statements.at(-1).sql, 'COMMIT');
});

test('duplicate active request returns its existing pending id without creating another job', async () => {
  const pool = fakePool((sql) => {
    if (sql.includes('SELECT id,deletion_requested_at FROM devicecontrol.accounts')) return { rowCount: 1, rows: [{ id: 'account-1', deletion_requested_at: null }] };
    if (sql.includes('SELECT id,status FROM devicecontrol.data_requests')) return { rowCount: 1, rows: [{ id: 'request-existing', status: 'pending' }] };
    return { rowCount: 1, rows: [] };
  });
  const repository = new DataRequestRepository(pool);
  const result = await repository.createDataRequest({ accountId: 'account-1', userId: 'owner-1', type: 'delete' });
  assert.deepEqual(result, { id: 'request-existing', status: 'pending', type: 'delete', duplicate: true });
  assert.equal(pool.statements.some((s) => s.sql.includes('INSERT INTO devicecontrol.data_request_jobs')), false);
});

test('account deletion refuses to remove metadata while object storage cleanup is unavailable', async () => {
  const pool = fakePool((sql) => {
    if (sql.includes('SELECT id FROM devicecontrol.data_request_jobs')) return { rowCount: 1, rows: [{ id: 'job-1' }] };
    if (sql.includes('SELECT id,deletion_requested_at FROM devicecontrol.accounts')) return { rowCount: 1, rows: [{ id: 'account-1', deletion_requested_at: new Date() }] };
    if (sql.includes('SELECT count(*)::int AS count FROM devicecontrol.user_files')) return { rowCount: 1, rows: [{ count: 1 }] };
    if (sql.includes('SELECT count(*)::int AS count FROM devicecontrol.upload_intents')) return { rowCount: 1, rows: [{ count: 0 }] };
    return { rowCount: 1, rows: [] };
  });
  const repository = new DataRequestRepository(pool);
  await assert.rejects(
    repository.completeDeleteJob({ job: { id: 'job-1', workerId: 'worker-1', accountId: 'account-1', dataRequestId: 'request-1', leaseMs: 300000 } }),
    (error) => error.code === 'storage_cleanup_required',
  );
  assert.equal(pool.statements.some((s) => s.sql.startsWith('DELETE FROM devicecontrol.devices')), false);
  assert.equal(pool.statements.at(-1).sql, 'ROLLBACK');
});

test('export artifact retrieval is account-scoped and expiry-filtered', async () => {
  const pool = fakePool((sql) => ({ rowCount: 1, rows: sql.includes('data_request_artifacts') ? [{ payload: { devices: [] }, expires_at: new Date() }] : [] }));
  const repository = new DataRequestRepository(pool);
  const artifact = await repository.getDataRequestArtifact({ accountId: 'account-1', requestId: 'request-1' });
  assert.deepEqual(artifact.payload, {
    devices: [], deviceHealthSnapshots: [], notificationMetadata: [], notificationAllowlists: [], events: [],
    capabilityGrants: [], deviceConsents: [], devicePermissionStates: [], installedAppSnapshots: [], locationSamples: [], files: [],
  });
  const artifactQuery = pool.statements.find((statement) => statement.sql.includes('data_request_artifacts'));
  assert.ok(artifactQuery);
  assert.match(artifactQuery.sql, /a\.account_id=\$1/);
  assert.match(artifactQuery.sql, /a\.expires_at>\$3/);
});

test('upload intent is inserted only while both file grants and their versions remain active', async () => {
  const pool = fakePool((sql) => {
    if (sql.includes('SELECT id,collection_paused_at,collection_pause_version FROM devicecontrol.accounts')) return { rowCount: 1, rows: [{ id: 'account-1', collection_paused_at: null, collection_pause_version: 0 }] };
    if (sql.includes('SELECT d.status,g.id,g.enabled')) return { rowCount: 1, rows: [{ status: 'active', id: 'grant-1', enabled: true, version: 3, consent_enabled: true, consent_version: 'device-consent-v1' }] };
    return { rowCount: 1, rows: [] };
  });
  const repository = new DataRequestRepository(pool);
  await repository.createUploadIntentAtomically({
    id: 'file-1', accountId: 'account-1', deviceId: 'device-1', capabilityGrantId: 'grant-1',
    expectedGrantVersion: 3, expectedConsentVersion: 'device-consent-v1', objectKey: 'device-files/opaque',
    method: 'PUT', expectedSizeBytes: 123, expectedMimeType: 'image/png', expectedSha256: 'a'.repeat(64),
    displayName: 'photo.png', selectionSource: 'android_photo_picker', expiresAt: new Date(Date.now()+60000), createdAt: new Date(),
  });
  assert.ok(pool.statements.some((s) => s.sql.includes('INSERT INTO devicecontrol.upload_intents')));
  assert.equal(pool.statements.at(-1).sql, 'COMMIT');
});

test('upload intent creation fails closed if either capability gate changed', async () => {
  const pool = fakePool((sql) => {
    if (sql.includes('SELECT id,collection_paused_at,collection_pause_version FROM devicecontrol.accounts')) return { rowCount: 1, rows: [{ id: 'account-1', collection_paused_at: null, collection_pause_version: 0 }] };
    if (sql.includes('SELECT d.status,g.id,g.enabled')) return { rowCount: 1, rows: [{ status: 'active', id: 'grant-1', enabled: false, version: 4, consent_enabled: true, consent_version: 'device-consent-v1' }] };
    return { rowCount: 1, rows: [] };
  });
  const repository = new DataRequestRepository(pool);
  await assert.rejects(repository.createUploadIntentAtomically({
    id: 'file-1', accountId: 'account-1', deviceId: 'device-1', capabilityGrantId: 'grant-1',
    expectedGrantVersion: 3, expectedConsentVersion: 'device-consent-v1', objectKey: 'device-files/opaque',
    method: 'PUT', expectedSizeBytes: 123, expectedMimeType: 'image/png', expectedSha256: 'a'.repeat(64),
    displayName: 'photo.png', selectionSource: 'android_photo_picker', expiresAt: new Date(Date.now()+60000), createdAt: new Date(),
  }), (error) => error.code === 'upload_gate_changed');
  assert.equal(pool.statements.some((s) => s.sql.includes('INSERT INTO devicecontrol.upload_intents')), false);
  assert.equal(pool.statements.at(-1).sql, 'ROLLBACK');
});

test('device capability read model uses the public camelCase contract and effective two-party gate', async () => {
  const pool = fakePool((sql) => ({
    rowCount: 1,
    rows: [{
      capability: 'device_health', owner_grant_enabled: true, grant_version: 2,
      disclosure_version: 'owner-grant-v1', device_consent_enabled: true,
      consent_version: 'device-consent-v1', state_version: 4,
      os_permission_state: 'not_required', received_at: new Date('2026-01-01T00:00:00Z'),
      privacy_notice_version: 'privacy-notice-v3', privacy_notice_accepted_at: new Date().toISOString(),
    }],
  }));
  const repository = new DataRequestRepository(pool);
  const [state] = await repository.getDeviceCapabilities({ accountId: 'account-1', deviceId: 'device-1' });
  assert.equal(state.ownerGrantEnabled, true);
  assert.equal(state.enabled, true);
  assert.equal(state.deviceConsentEnabled, true);
  assert.equal(state.state, 'enabled');
  assert.equal(state.version, 4);
  assert.equal(state.osPermissionState, 'not_required');
  assert.equal('owner_grant_enabled' in state, false);
});

test('revoking an owner capability grant also revokes device consent in the same transaction', async () => {
  const pool = fakePool((sql) => {
    if (sql.includes('SELECT id,status FROM devicecontrol.devices')) return { rowCount: 1, rows: [{ id: 'device-1', status: 'active' }] };
    if (sql.includes('SELECT 1 FROM devicecontrol.account_members')) return { rowCount: 1, rows: [{ '?column?': 1 }] };
    if (sql.includes('SELECT version FROM devicecontrol.capability_grants')) return { rowCount: 1, rows: [{ version: 3 }] };
    return { rowCount: 1, rows: [] };
  });
  const repository = new DataRequestRepository(pool);
  const result = await repository.updateOwnerCapabilityGrant({
    accountId: 'account-1', deviceId: 'device-1', capability: 'device_health',
    update: { enabled: false, expectedVersion: 3, grantVersion: 'owner-grant-v1' }, userId: 'owner-1',
  });
  assert.deepEqual(result, { status: 'updated', version: 4 });
  assert.ok(pool.statements.some((s) => s.sql.includes('UPDATE devicecontrol.device_consent_receipts SET enabled=false')));
});

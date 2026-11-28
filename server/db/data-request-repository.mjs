import { randomUUID } from 'node:crypto';
import { cursorTimestampSql, decodePageCursor, encodePageCursor, hasCurrentPrivacyNotice, PostgresRepository } from './postgres-repository.mjs';
import { NOTIFICATION_DISCLOSURE_VERSION } from '../core/notification-metadata.mjs';


/**
 * PostgreSQL-only durable data-request queue. Jobs and requests are inserted
 * in one transaction. A request remains pending until a worker commits its
 * result. Export credentials and opaque token hashes are never serialized.
 */
export class DataRequestRepository extends PostgresRepository {
  async createDataRequest({ accountId, userId, type }) {
    if (!['export', 'delete'].includes(type)) throw new Error('Unsupported data request type.');
    const id = randomUUID();
    const result = await this.transaction(async (client) => {
      const account = await client.query("SELECT id,deletion_requested_at FROM devicecontrol.accounts WHERE id=$1 AND status='active' FOR UPDATE", [accountId]);
      if (!account.rowCount) throw Object.assign(new Error('Account is unavailable.'), { code: 'account_unavailable' });
      if (type === 'export' && account.rows[0].deletion_requested_at) throw Object.assign(new Error('Account deletion has already been requested.'), { code: 'account_deletion_requested', status: 409 });
      const prior = await client.query("SELECT id,status FROM devicecontrol.data_requests WHERE account_id=$1 AND request_type=$2 AND status IN ('pending','processing') ORDER BY requested_at DESC LIMIT 1", [accountId, type]);
      if (prior.rowCount) return { id: prior.rows[0].id, status: prior.rows[0].status, type, duplicate: true };
      await client.query(
        'INSERT INTO devicecontrol.data_requests(id,account_id,request_type,requested_by_user_id) VALUES($1,$2,$3,$4)',
        [id, accountId, type, userId],
      );
      await client.query(
        'INSERT INTO devicecontrol.data_request_jobs(id,data_request_id,account_id,job_type) VALUES($1,$2,$3,$4)',
        [randomUUID(), id, accountId, type],
      );
      if (type === 'delete') {
        await client.query('UPDATE devicecontrol.accounts SET deletion_requested_at=COALESCE(deletion_requested_at,now()) WHERE id=$1', [accountId]);
        const cancelledExports=await client.query("UPDATE devicecontrol.data_request_jobs SET status='failed',locked_at=NULL,locked_by=NULL,last_error_code='account_deletion_requested',updated_at=now() WHERE account_id=$1 AND job_type='export' AND status IN ('pending','processing') RETURNING data_request_id",[accountId]);
        if(cancelledExports.rowCount){
          await client.query("UPDATE devicecontrol.data_requests SET status='failed' WHERE id=ANY($1::uuid[]) AND status IN ('pending','processing')",[cancelledExports.rows.map((row)=>row.data_request_id)]);
          await client.query("INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome,safe_metadata) VALUES($1,$2,'system',$3,'data_request.export.cancelled','account',$4,'success',jsonb_build_object('code','account_deletion_requested'))",[randomUUID(),accountId,userId,accountId]);
        }
        await client.query("UPDATE devicecontrol.devices SET status='revoked',revoked_at=COALESCE(revoked_at,now()),credential_generation=credential_generation+1 WHERE account_id=$1 AND status='active'", [accountId]);
        await client.query("UPDATE devicecontrol.device_credential_families f SET status='revoked',revoked_at=COALESCE(f.revoked_at,now()) FROM devicecontrol.devices d WHERE d.id=f.device_id AND d.account_id=$1 AND f.status='active'", [accountId]);
        await client.query("UPDATE devicecontrol.device_credentials c SET revoked_at=COALESCE(c.revoked_at,now()) FROM devicecontrol.devices d WHERE d.id=c.device_id AND d.account_id=$1 AND c.revoked_at IS NULL", [accountId]);
        await client.query("UPDATE devicecontrol.capability_grants g SET enabled=false,version=g.version+1,revoked_at=COALESCE(g.revoked_at,now()),updated_at=now() FROM devicecontrol.devices d WHERE d.id=g.device_id AND d.account_id=$1 AND g.enabled=true", [accountId]);
        await client.query("UPDATE devicecontrol.device_consent_receipts c SET enabled=false,state_version=state_version+1,received_at=now() FROM devicecontrol.devices d WHERE d.id=c.device_id AND d.account_id=$1 AND c.enabled=true", [accountId]);
      }
      await client.query(
        "INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome) VALUES($1,$2,'user',$3,$4,'data_request',$5,'accepted')",
        [randomUUID(), accountId, userId, 'data_request.' + type, id],
      );
      return { id, status: 'pending', type, duplicate: false };
    });
    return result;
  }

  async listDataRequests({ accountId, limit = 20, cursor = null, type = null }) {
    const pageLimit = Math.min(50, Math.max(1, limit));
    const after = decodePageCursor(cursor);
    const result = await this.pool.query(
      `SELECT id,request_type,status,requested_at,completed_at,${cursorTimestampSql('requested_at')} FROM devicecontrol.data_requests
       WHERE account_id=$1 AND ($2::text IS NULL OR request_type=$2)
         AND ($3::timestamptz IS NULL OR (requested_at,id)<($3::timestamptz,$4::uuid))
       ORDER BY requested_at DESC,id DESC LIMIT $5`,
      [accountId, type, after?.at ?? null, after?.id ?? null, pageLimit],
    );
    const last = result.rows.at(-1);
    return {
      items: result.rows.map((r) => ({ id: r.id, type: r.request_type, status: r.status, requestedAt: r.requested_at, completedAt: r.completed_at })),
      nextCursor: result.rows.length === pageLimit && last ? encodePageCursor(last, 'cursor_at') : null,
    };
  }

  async listNotificationAuthorizedDeviceIds({ accountId, requiredOwnerGrantVersion = 'owner-grant-v1', requiredConsentVersion = NOTIFICATION_DISCLOSURE_VERSION, requiredAllowlistVersion = NOTIFICATION_DISCLOSURE_VERSION, requiredPrivacyNoticeVersion = 'privacy-notice-v3' }, executor = this.pool) {
    // Keep the same account -> devices -> grants -> consents -> allowlists lock order
    // as collection/revocation. A revocation either wins before this read or waits
    // until the export snapshot has committed; it cannot race a stale authorization.
    const accountResult = await executor.query('SELECT status,deleted_at,deletion_requested_at,collection_paused_at FROM devicecontrol.accounts WHERE id=$1 FOR SHARE', [accountId]);
    const account = accountResult.rows[0];
    if (!account || account.status !== 'active' || account.deleted_at != null || account.deletion_requested_at != null || account.collection_paused_at != null) return [];
    const devices = await executor.query('SELECT id,status,privacy_notice_version,privacy_notice_accepted_at FROM devicecontrol.devices WHERE account_id=$1 ORDER BY id FOR SHARE', [accountId]);
    if (!devices.rowCount) return [];
    const grants = await executor.query(`SELECT g.device_id,g.enabled,g.grant_version FROM devicecontrol.capability_grants g
      JOIN devicecontrol.devices d ON d.id=g.device_id WHERE d.account_id=$1 AND g.capability='selected_notification_metadata'
      ORDER BY g.device_id FOR SHARE OF g`, [accountId]);
    const consents = await executor.query(`SELECT c.device_id,c.enabled,c.consent_version,c.os_permission_state FROM devicecontrol.device_consent_receipts c
      JOIN devicecontrol.devices d ON d.id=c.device_id WHERE d.account_id=$1 AND c.capability='selected_notification_metadata'
      ORDER BY c.device_id FOR SHARE OF c`, [accountId]);
    const allowlists = await executor.query(`SELECT n.device_id,n.packages,n.grant_version FROM devicecontrol.notification_app_allowlists n
      JOIN devicecontrol.devices d ON d.id=n.device_id WHERE d.account_id=$1 ORDER BY n.device_id FOR SHARE OF n`, [accountId]);
    const grantByDevice = new Map(grants.rows.map((row) => [row.device_id, row]));
    const consentByDevice = new Map(consents.rows.map((row) => [row.device_id, row]));
    const allowlistByDevice = new Map(allowlists.rows.map((row) => [row.device_id, row]));
    const now = new Date().toISOString();
    return devices.rows.filter((device) => {
      const grant = grantByDevice.get(device.id);
      const consent = consentByDevice.get(device.id);
      const allowlist = allowlistByDevice.get(device.id);
      const acceptedAt = device.privacy_notice_accepted_at instanceof Date ? device.privacy_notice_accepted_at.toISOString() : device.privacy_notice_accepted_at;
      return device.status === 'active' && hasCurrentPrivacyNotice({version:device.privacy_notice_version,acceptedAt,requiredVersion:requiredPrivacyNoticeVersion,now}) &&
        grant?.enabled === true && grant.grant_version === requiredOwnerGrantVersion &&
        consent?.enabled === true && consent.consent_version === requiredConsentVersion && consent.os_permission_state === 'granted' &&
        allowlist?.grant_version === requiredAllowlistVersion && Array.isArray(allowlist.packages) && allowlist.packages.length > 0;
    }).map((device) => device.id);
  }

  async listDeviceHealthAuthorizedDeviceIds({ accountId, requiredOwnerGrantVersion = 'owner-grant-v1', requiredConsentVersion = 'device-consent-v1', requiredPrivacyNoticeVersion = 'privacy-notice-v3' }, executor = this.pool) {
    const accountResult = await executor.query('SELECT status,deleted_at,deletion_requested_at,collection_paused_at FROM devicecontrol.accounts WHERE id=$1 FOR SHARE', [accountId]);
    const account = accountResult.rows[0];
    if (!account || account.status !== 'active' || account.deleted_at != null || account.deletion_requested_at != null || account.collection_paused_at != null) return [];
    const devices = await executor.query('SELECT id,status,privacy_notice_version,privacy_notice_accepted_at FROM devicecontrol.devices WHERE account_id=$1 ORDER BY id FOR SHARE', [accountId]);
    const grants = await executor.query(`SELECT g.device_id,g.enabled,g.grant_version FROM devicecontrol.capability_grants g
      JOIN devicecontrol.devices d ON d.id=g.device_id WHERE d.account_id=$1 AND g.capability='device_health'
      ORDER BY g.device_id FOR SHARE OF g`, [accountId]);
    const consents = await executor.query(`SELECT c.device_id,c.enabled,c.consent_version,c.os_permission_state FROM devicecontrol.device_consent_receipts c
      JOIN devicecontrol.devices d ON d.id=c.device_id WHERE d.account_id=$1 AND c.capability='device_health'
      ORDER BY c.device_id FOR SHARE OF c`, [accountId]);
    const grantByDevice = new Map(grants.rows.map((row) => [row.device_id, row]));
    const consentByDevice = new Map(consents.rows.map((row) => [row.device_id, row]));
    const now = new Date().toISOString();
    return devices.rows.filter((device) => {
      const grant = grantByDevice.get(device.id);
      const consent = consentByDevice.get(device.id);
      const acceptedAt = device.privacy_notice_accepted_at instanceof Date ? device.privacy_notice_accepted_at.toISOString() : device.privacy_notice_accepted_at;
      return device.status === 'active' && hasCurrentPrivacyNotice({version:device.privacy_notice_version,acceptedAt,requiredVersion:requiredPrivacyNoticeVersion,now}) &&
        grant?.enabled === true && grant.grant_version === requiredOwnerGrantVersion &&
        consent?.enabled === true && consent.consent_version === requiredConsentVersion && consent.os_permission_state === 'not_required';
    }).map((device) => device.id);
  }

  async getDataRequestArtifact({ accountId, requestId, now = new Date(), requiredOwnerGrantVersion = 'owner-grant-v1', requiredConsentVersion = NOTIFICATION_DISCLOSURE_VERSION, requiredAllowlistVersion = NOTIFICATION_DISCLOSURE_VERSION, requiredDeviceHealthConsentVersion = 'device-consent-v1', requiredPrivacyNoticeVersion = 'privacy-notice-v3' }) {
    return this.transaction(async (client) => {
      const result = await client.query(
        "SELECT a.payload,a.expires_at FROM devicecontrol.data_request_artifacts a JOIN devicecontrol.data_requests r ON r.id=a.data_request_id AND r.account_id=a.account_id WHERE a.account_id=$1 AND a.data_request_id=$2 AND a.expires_at>$3 AND r.request_type='export' AND r.status='completed'",
        [accountId, requestId, now],
      );
      const artifact = result.rows[0];
      if (!artifact) return null;
      const allowedDeviceIds = new Set(await this.listNotificationAuthorizedDeviceIds({
        accountId, requiredOwnerGrantVersion, requiredConsentVersion, requiredAllowlistVersion, requiredPrivacyNoticeVersion,
      }, client));
      const allowedHealthDeviceIds = new Set(await this.listDeviceHealthAuthorizedDeviceIds({
        accountId, requiredOwnerGrantVersion, requiredConsentVersion: requiredDeviceHealthConsentVersion, requiredPrivacyNoticeVersion,
      }, client));
      const payload = typeof artifact.payload === 'string' ? JSON.parse(artifact.payload) : artifact.payload;
      const safePayload = { ...payload };
      delete safePayload.fileContentDelivery;
      return {
        ...artifact,
        payload: {
          ...safePayload,
          deviceHealthSnapshots: (Array.isArray(payload?.deviceHealthSnapshots) ? payload.deviceHealthSnapshots : [])
            .filter((row) => allowedHealthDeviceIds.has(row.device_id)),
          notificationMetadata: (Array.isArray(payload?.notificationMetadata) ? payload.notificationMetadata : [])
            .filter((row) => allowedDeviceIds.has(row.device_id)),
          notificationAllowlists: (Array.isArray(payload?.notificationAllowlists) ? payload.notificationAllowlists : [])
            .filter((row) => allowedDeviceIds.has(row.device_id)),
          events: (Array.isArray(payload?.events) ? payload.events : [])
            .filter((row) => (row.capability === 'device_health' && allowedHealthDeviceIds.has(row.device_id)) ||
              (row.capability === 'selected_notification_metadata' && allowedDeviceIds.has(row.device_id))),
          capabilityGrants: (Array.isArray(payload?.capabilityGrants) ? payload.capabilityGrants : [])
            .filter((row) => row.capability === 'device_health' || row.capability === 'selected_notification_metadata'),
          deviceConsents: (Array.isArray(payload?.deviceConsents) ? payload.deviceConsents : [])
            .filter((row) => row.capability === 'device_health' || row.capability === 'selected_notification_metadata'),
          devicePermissionStates: [],
          installedAppSnapshots: [],
          locationSamples: [],
          files: [],
        },
      };
    });
  }

  async getDataRequestStatus({ accountId, requestId, type = null }) {
    const result = await this.pool.query(
      'SELECT id,request_type,status,requested_at,completed_at FROM devicecontrol.data_requests WHERE account_id=$1 AND id=$2 AND ($3::text IS NULL OR request_type=$3)',
      [accountId, requestId, type],
    );
    const row = result.rows[0];
    return row ? { id: row.id, type: row.request_type, status: row.status, requestedAt: row.requested_at, completedAt: row.completed_at } : null;
  }

  async requeueFailedDataRequestAtomically({ requestId, operatorId, reasonCode, now = new Date() }) {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(requestId ?? ''))) throw new Error('A valid data request ID is required.');
    if (typeof operatorId !== 'string' || !operatorId.trim() || operatorId.length > 128) throw new Error('A bounded operator identity is required.');
    if (typeof reasonCode !== 'string' || !/^[a-z0-9_-]{1,64}$/i.test(reasonCode)) throw new Error('A safe recovery reason code is required.');
    return this.transaction(async (client) => {
      const result = await client.query(`SELECT r.id,r.account_id,r.request_type,r.status request_status,
          a.status account_status,a.deletion_requested_at,j.id job_id,j.status job_status,j.last_error_code
        FROM devicecontrol.data_requests r
        JOIN devicecontrol.accounts a ON a.id=r.account_id
        JOIN devicecontrol.data_request_jobs j ON j.data_request_id=r.id
        WHERE r.id=$1 FOR UPDATE OF r,a,j`, [requestId]);
      const row = result.rows[0];
      if (!row) return { status: 'not_found' };
      if (row.account_status !== 'active') return { status: 'account_unavailable' };
      if (row.job_status !== 'failed' || row.request_status !== 'failed') return { status: 'not_terminally_failed' };
      if (row.request_type === 'delete' && !row.deletion_requested_at) return { status: 'deletion_lock_missing' };
      if (row.request_type === 'export' && row.deletion_requested_at) return { status: 'account_deletion_requested' };

      await client.query(`UPDATE devicecontrol.data_request_jobs SET status='pending',attempts=0,available_at=$2,
        locked_at=NULL,locked_by=NULL,last_error_code=NULL,completed_at=NULL,updated_at=$2 WHERE id=$1 AND status='failed'`,
      [row.job_id, now]);
      await client.query("UPDATE devicecontrol.data_requests SET status='pending',completed_at=NULL WHERE id=$1 AND status='failed'", [row.id]);
      await client.query(`INSERT INTO devicecontrol.security_audit_events(
        id,account_id,actor_type,actor_id,action,target_type,target_id,outcome,safe_metadata
      ) VALUES($1,$2,'system',$3,'data_request.requeued','data_request',$4,'accepted',jsonb_build_object('reason_code',$5::text,'previous_error_code',$6::text))`,
      [randomUUID(), row.account_id, operatorId.trim(), row.id, reasonCode, row.last_error_code ?? 'unknown']);
      return { status: 'requeued', requestId: row.id, type: row.request_type };
    });
  }

  async createUploadIntentAtomically(intent) {
    return this.transaction(async (client) => {
      const account=await client.query("SELECT id,collection_paused_at,collection_pause_version FROM devicecontrol.accounts WHERE id=$1 AND status='active' AND deletion_requested_at IS NULL FOR UPDATE",[intent.accountId]);
      if(!account.rowCount)throw Object.assign(new Error('Account is unavailable for new file uploads.'),{code:'account_deletion_requested',status:403});
      if(account.rows[0].collection_paused_at)throw Object.assign(new Error('Account-wide collection is paused.'),{code:'account_collection_paused',status:403});
      const gate = await client.query(`SELECT d.status,g.id,g.enabled,g.version,c.enabled consent_enabled,c.consent_version
        FROM devicecontrol.devices d
        JOIN devicecontrol.capability_grants g ON g.device_id=d.id AND g.capability='user_selected_files'
        JOIN devicecontrol.device_consent_receipts c ON c.device_id=d.id AND c.capability='user_selected_files'
        WHERE d.id=$1 AND d.account_id=$2 FOR UPDATE OF d,g,c`, [intent.deviceId, intent.accountId]);
      const row = gate.rows[0];
      if (!row || row.status !== 'active' || !row.enabled || !row.consent_enabled ||
          row.id !== intent.capabilityGrantId || row.version !== intent.expectedGrantVersion ||
          row.consent_version !== intent.expectedConsentVersion) {
        throw Object.assign(new Error('File capability grant or consent changed before intent creation.'), { code: 'upload_gate_changed' });
      }
      await client.query(`INSERT INTO devicecontrol.upload_intents(
        id,account_id,device_id,capability_grant_id,expected_grant_version,expected_consent_version,
        object_key,method,expected_size,expected_mime,expected_sha256,display_name,selection_source,expires_at,created_at,collection_pause_version
      ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [intent.id,intent.accountId,intent.deviceId,intent.capabilityGrantId,intent.expectedGrantVersion,intent.expectedConsentVersion,
        intent.objectKey,intent.method,intent.expectedSizeBytes,intent.expectedMimeType,intent.expectedSha256,intent.displayName,
        intent.selectionSource,intent.expiresAt,intent.createdAt,account.rows[0].collection_pause_version]);
    });
  }

  async findUploadIntentForDevice({ fileId, accountId, deviceId }) {
    const result = await this.pool.query(`SELECT i.*,d.status device_status,(a.collection_paused_at IS NOT NULL OR a.deletion_requested_at IS NOT NULL OR a.status<>'active') account_paused,(a.collection_pause_version<>i.collection_pause_version) pause_version_changed,g.enabled owner_grant_enabled,c.enabled device_consent_enabled
      FROM devicecontrol.upload_intents i
      JOIN devicecontrol.devices d ON d.id=i.device_id AND d.account_id=i.account_id
      JOIN devicecontrol.accounts a ON a.id=i.account_id
      JOIN devicecontrol.capability_grants g ON g.id=i.capability_grant_id AND g.device_id=i.device_id
      JOIN devicecontrol.device_consent_receipts c ON c.device_id=i.device_id AND c.capability='user_selected_files'
      WHERE i.id=$1 AND i.account_id=$2 AND i.device_id=$3`, [fileId,accountId,deviceId]);
    const r=result.rows[0];
    return r&&{
      id:r.id,accountId:r.account_id,deviceId:r.device_id,capabilityGrantId:r.capability_grant_id,
      expectedGrantVersion:r.expected_grant_version,expectedConsentVersion:r.expected_consent_version,
      objectKey:r.object_key,method:r.method,expectedSizeBytes:Number(r.expected_size),expectedMimeType:r.expected_mime,
      expectedSha256:r.expected_sha256,displayName:r.display_name,selectionSource:r.selection_source,
      expiresAt:r.expires_at,consumedAt:r.consumed_at,deviceStatus:r.device_status,
      accountPaused:r.account_paused===true,
      pauseVersionChanged:r.pause_version_changed===true,
      ownerGrantEnabled:r.owner_grant_enabled,deviceConsentEnabled:r.device_consent_enabled,
    };
  }

  async completeUploadIntentAtomically(input) {
    return this.transaction(async (client) => {
      const account=await client.query("SELECT id,collection_paused_at,collection_pause_version FROM devicecontrol.accounts WHERE id=$1 AND status='active' AND deletion_requested_at IS NULL FOR UPDATE",[input.accountId]);
      if(!account.rowCount)return {status:'rejected'};
      if(account.rows[0].collection_paused_at)return {status:'paused'};
      const result=await client.query(`SELECT i.*,d.status device_status,g.enabled owner_grant_enabled,g.version grant_version,
        c.enabled device_consent_enabled,c.consent_version
        FROM devicecontrol.upload_intents i
        JOIN devicecontrol.devices d ON d.id=i.device_id AND d.account_id=i.account_id
        JOIN devicecontrol.capability_grants g ON g.id=i.capability_grant_id AND g.device_id=i.device_id
        JOIN devicecontrol.device_consent_receipts c ON c.device_id=i.device_id AND c.capability='user_selected_files'
        WHERE i.id=$1 AND i.account_id=$2 AND i.device_id=$3 FOR UPDATE OF i,d,g,c`,
        [input.fileId,input.accountId,input.deviceId]);
      const r=result.rows[0];
      if(r&&r.collection_pause_version!==account.rows[0].collection_pause_version)return {status:'pause_version_changed'};
      if(!r||r.consumed_at||r.device_status!=='active'||!r.owner_grant_enabled||!r.device_consent_enabled||
        new Date(r.expires_at)<=new Date(input.completedAt)||
        r.capability_grant_id!==input.capabilityGrantId||r.grant_version!==input.expectedGrantVersion||r.consent_version!==input.expectedConsentVersion||
        r.expected_grant_version!==input.expectedGrantVersion||r.expected_consent_version!==input.expectedConsentVersion||
        r.object_key!==input.objectKey||Number(r.expected_size)!==input.verifiedSizeBytes||r.expected_mime!==input.verifiedMimeType||
        r.expected_sha256!==input.verifiedSha256||input.scanStatus!=='clean')return {status:'rejected'};
      await client.query(`INSERT INTO devicecontrol.user_files(
        id,account_id,device_id,object_key,object_version_id,display_name,mime_type,size_bytes,sha256,upload_url_expires_at,
        scan_status,scanner_version,scanned_at,created_at
      ) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
      [input.fileId,input.accountId,input.deviceId,input.objectKey,input.verifiedObjectVersionId,r.display_name,
        input.verifiedMimeType,input.verifiedSizeBytes,input.verifiedSha256,r.expires_at,input.scanStatus,input.scannerVersion,input.scannedAt,input.completedAt]);
      await client.query('UPDATE devicecontrol.upload_intents SET consumed_at=$2 WHERE id=$1',[input.fileId,input.completedAt]);
      await client.query(`INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome)
        VALUES($1,$2,'device',$3,'file.upload.completed','file',$4,'success')`,
      [randomUUID(),input.accountId,input.deviceId,input.fileId]);
      return {status:'completed',fileId:input.fileId};
    });
  }

  async findUserFileForOwner({ accountId, deviceId, fileId }) {
    const result=await this.pool.query(`SELECT f.id,f.account_id,f.device_id,f.object_key,f.object_version_id,f.display_name,f.mime_type,f.deleted_at,f.upload_url_expires_at
      FROM devicecontrol.user_files f WHERE f.account_id=$1 AND f.device_id=$2 AND f.id=$3`,[accountId,deviceId,fileId]);
    return result.rows[0]??null;
  }

  async markUserFileDeletedAtomically({ accountId, deviceId, fileId, objectVersionId, userId, actorType='user', deletedAt=new Date() }) {
    return this.transaction(async(client)=>{
      if(!['user','system'].includes(actorType))throw new Error('Invalid file deletion audit actor.');
      const account=await client.query("SELECT id FROM devicecontrol.accounts WHERE id=$1 AND status='active' FOR SHARE",[accountId]);
      if(!account.rowCount)return {status:'not_found'};
      if(actorType==='user'){
        const owner=await client.query("SELECT 1 FROM devicecontrol.account_members WHERE account_id=$1 AND user_id=$2 AND role='owner' FOR SHARE",[accountId,userId]);
        if(!owner.rowCount)return {status:'forbidden'};
      }
      const result=await client.query('SELECT id,object_version_id,deleted_at,upload_url_expires_at FROM devicecontrol.user_files WHERE account_id=$1 AND device_id=$2 AND id=$3 FOR UPDATE',[accountId,deviceId,fileId]);
      const file=result.rows[0];
      if(!file)return {status:'not_found'};
      if(file.object_version_id!==objectVersionId)return {status:'version_mismatch'};
      if(file.deleted_at)return {status:'deleted'};
      if(!file.upload_url_expires_at)return {status:'upload_url_expiry_unknown'};
      if(new Date(file.upload_url_expires_at).getTime()+60000>new Date(deletedAt).getTime())return {status:'upload_url_active'};
      await client.query('UPDATE devicecontrol.user_files SET deleted_at=$2 WHERE id=$1',[fileId,deletedAt]);
      await client.query(`INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome)
        VALUES($1,$2,$3,$4,'file.deleted','file',$5,'success')`,[randomUUID(),accountId,actorType,userId,fileId]);
      return {status:'deleted'};
    });
  }

  async listAccountStorageCleanup({accountId}) {
    const [files,intents]=await Promise.all([
      this.pool.query(`SELECT f.id,f.device_id,f.object_key,f.object_version_id,f.upload_url_expires_at
        FROM devicecontrol.user_files f WHERE f.account_id=$1 AND f.deleted_at IS NULL ORDER BY f.created_at`,[accountId]),
      this.pool.query('SELECT id,device_id,object_key,expires_at,consumed_at FROM devicecontrol.upload_intents WHERE account_id=$1 ORDER BY created_at',[accountId]),
    ]);
    return {files:files.rows,intents:intents.rows};
  }

  async listExpiredUploadIntents({now=new Date(),limit=25}) {
    const result=await this.pool.query(`SELECT id,account_id,device_id,object_key,expires_at
      FROM devicecontrol.upload_intents
      WHERE consumed_at IS NULL AND expires_at<=$1::timestamptz-interval '60 seconds'
      ORDER BY expires_at LIMIT $2`,[now,Math.min(100,Math.max(1,Math.trunc(limit)))]);
    return result.rows;
  }

  async cleanupExpiredUploadIntentAtomically({accountId,intentId,objectKey,workerId,now=new Date(),cleanupStorage}) {
    if(typeof cleanupStorage!=='function')throw new Error('Expired upload cleanup requires a storage cleanup callback.');
    return this.transaction(async(client)=>{
      const result=await client.query('SELECT id,object_key,expires_at,consumed_at FROM devicecontrol.upload_intents WHERE id=$1 AND account_id=$2 FOR UPDATE',[intentId,accountId]);
      const intent=result.rows[0];
      if(!intent)return {status:'not_found'};
      if(intent.object_key!==objectKey)return {status:'mismatch'};
      if(intent.consumed_at!=null)return {status:'consumed'};
      if(new Date(intent.expires_at).getTime()+60000>new Date(now).getTime())return {status:'not_expired'};
      // Hold the intent row lock across external deletion. Completion takes the
      // same lock, so it cannot register a file after its object is removed.
      await cleanupStorage({objectKey:intent.object_key,uploadUrlExpiresAt:intent.expires_at});
      const removed=await client.query('DELETE FROM devicecontrol.upload_intents WHERE id=$1 AND account_id=$2 AND consumed_at IS NULL RETURNING id',[intentId,accountId]);
      if(!removed.rowCount)return {status:'consumed'};
      await client.query(`INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome,safe_metadata)
        VALUES($1,$2,'system',$3,'file.upload_intent.expired_cleanup','upload_intent',$4,'success',jsonb_build_object('code','expired'))`,
        [randomUUID(),accountId,workerId,intentId]);
      return {status:'cleaned'};
    });
  }

  async removeExpiredUploadIntentAtomically({accountId,intentId,objectKey,workerId,now=new Date()}) {
    return this.transaction(async(client)=>{
      const result=await client.query('SELECT id,object_key,expires_at,consumed_at FROM devicecontrol.upload_intents WHERE id=$1 AND account_id=$2 FOR UPDATE',[intentId,accountId]);
      const intent=result.rows[0];
      if(!intent)return {status:'not_found'};
      if(intent.object_key!==objectKey)return {status:'mismatch'};
      if(new Date(intent.expires_at).getTime()+60000>new Date(now).getTime())return {status:'not_expired'};
      await client.query('DELETE FROM devicecontrol.upload_intents WHERE id=$1 AND account_id=$2',[intentId,accountId]);
      await client.query(`INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome,safe_metadata)
        VALUES($1,$2,'system',$3,'file.upload_intent.expired_cleanup','upload_intent',$4,'success',jsonb_build_object('code','expired'))`,
        [randomUUID(),accountId,workerId,intentId]);
      return {status:'cleaned'};
    });
  }

  async buildAccountExportSnapshot({ accountId, requiredOwnerGrantVersion = 'owner-grant-v1', requiredConsentVersion = NOTIFICATION_DISCLOSURE_VERSION, requiredAllowlistVersion = NOTIFICATION_DISCLOSURE_VERSION, requiredDeviceHealthConsentVersion = 'device-consent-v1', requiredPrivacyNoticeVersion = 'privacy-notice-v3' }) {
    const client = await this.pool.connect();
    try {
      // This snapshot performs no writes, but it takes shared authorization locks
      // so a consent revocation cannot commit ahead of a stale export response.
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
      const read = async (sql) => (await client.query(sql, [accountId])).rows;
      const accountRows = await read("SELECT id,name,status,created_at FROM devicecontrol.accounts WHERE id=$1 AND status='active' AND deletion_requested_at IS NULL");
      if (!accountRows[0]) throw Object.assign(new Error('Account is unavailable.'), { code: 'account_unavailable' });
      const allowedNotificationDeviceIds = await this.listNotificationAuthorizedDeviceIds({
        accountId, requiredOwnerGrantVersion, requiredConsentVersion, requiredAllowlistVersion, requiredPrivacyNoticeVersion,
      }, client);
      const allowedHealthDeviceIds = await this.listDeviceHealthAuthorizedDeviceIds({
        accountId, requiredOwnerGrantVersion, requiredConsentVersion: requiredDeviceHealthConsentVersion, requiredPrivacyNoticeVersion,
      }, client);
      const [
        members, devices, grants, consents, health, events, notifications, notificationAllowlists, requests, auditEvents,
      ] = await Promise.all([
        read('SELECT user_id,role,created_at FROM devicecontrol.account_members WHERE account_id=$1 ORDER BY created_at'),
        read('SELECT id,installation_id,label,manufacturer,model,android_version,android_sdk,app_version,status,last_seen_at,created_at FROM devicecontrol.devices WHERE account_id=$1 ORDER BY created_at'),
        read("SELECT g.device_id,g.capability,g.enabled,g.version,g.grant_version,g.granted_by_user_id,g.updated_at FROM devicecontrol.capability_grants g JOIN devicecontrol.devices d ON d.id=g.device_id WHERE d.account_id=$1 AND g.capability IN ('device_health','selected_notification_metadata') ORDER BY g.device_id,g.capability"),
        read("SELECT c.device_id,c.capability,c.consent_version,c.enabled,c.state_version,c.os_permission_state,c.user_action_at,c.received_at FROM devicecontrol.device_consent_receipts c JOIN devicecontrol.devices d ON d.id=c.device_id WHERE d.account_id=$1 AND c.capability IN ('device_health','selected_notification_metadata') ORDER BY c.device_id,c.capability"),
        (await client.query(`SELECT s.device_id,s.sequence,s.observed_at,s.received_at,s.battery_percent,s.charging,s.network_transport,s.app_health
          FROM devicecontrol.device_snapshots s JOIN devicecontrol.devices d ON d.id=s.device_id
          WHERE d.account_id=$1 AND s.device_id=ANY($2::uuid[]) AND (s.received_at>=now()-interval '30 days' OR NOT EXISTS (
            SELECT 1 FROM devicecontrol.device_snapshots newer WHERE newer.device_id=s.device_id AND newer.sequence>s.sequence))
          ORDER BY s.observed_at`, [accountId, allowedHealthDeviceIds])).rows,
        (await client.query("SELECT e.device_id,e.event_id,e.sequence,e.event_type,e.capability,e.occurred_at,e.received_at,e.safe_metadata FROM devicecontrol.device_events e JOIN devicecontrol.devices d ON d.id=e.device_id WHERE d.account_id=$1 AND e.received_at>=now()-interval '90 days' AND ((e.capability='device_health' AND e.device_id=ANY($2::uuid[])) OR (e.capability='selected_notification_metadata' AND e.device_id=ANY($3::uuid[]))) ORDER BY e.received_at", [accountId, allowedHealthDeviceIds, allowedNotificationDeviceIds])).rows,
        (await client.query("SELECT n.device_id,n.event_id,n.sequence,n.package_name,n.category,n.posted_at,n.received_at FROM devicecontrol.notification_metadata_events n JOIN devicecontrol.devices d ON d.id=n.device_id WHERE d.account_id=$1 AND n.device_id=ANY($2::uuid[]) AND n.received_at>=now()-interval '30 days' ORDER BY n.posted_at", [accountId, allowedNotificationDeviceIds])).rows,
        (await client.query('SELECT a.device_id,a.packages,a.version,a.grant_version,a.updated_by_user_id,a.updated_at FROM devicecontrol.notification_app_allowlists a JOIN devicecontrol.devices d ON d.id=a.device_id WHERE d.account_id=$1 AND a.device_id=ANY($2::uuid[]) ORDER BY a.device_id', [accountId, allowedNotificationDeviceIds])).rows,
        read('SELECT id,request_type,status,requested_at,completed_at FROM devicecontrol.data_requests WHERE account_id=$1 ORDER BY requested_at'),
        read('SELECT actor_type,actor_id,action,target_type,target_id,outcome,safe_metadata,created_at FROM devicecontrol.security_audit_events WHERE account_id=$1 ORDER BY created_at'),
      ]);
      const snapshot = {
        exportedAt: new Date().toISOString(), account: accountRows[0], members, devices,
        capabilityGrants: grants, deviceConsents: consents,
        deviceHealthSnapshots: health, events,
        notificationMetadata: notifications, notificationAllowlists,
        requests, securityAuditEvents: auditEvents,
      };
      await client.query('COMMIT');
      return snapshot;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async claimDataRequestJob({ workerId, now = new Date(), leaseMs = 300000 }) {
    return this.transaction(async (client) => {
      const result = await client.query(
        "WITH candidate AS (SELECT id FROM devicecontrol.data_request_jobs WHERE attempts<max_attempts AND ((status='pending' AND available_at<=$1) OR (status='processing' AND locked_at<=$1-($3 * interval '1 millisecond'))) ORDER BY available_at,created_at FOR UPDATE SKIP LOCKED LIMIT 1) UPDATE devicecontrol.data_request_jobs j SET status='processing',attempts=j.attempts+1,locked_at=$1,locked_by=$2,updated_at=$1 FROM candidate WHERE j.id=candidate.id RETURNING j.*",
        [now, workerId, leaseMs],
      );
      const row = result.rows[0];
      if (!row) return null;
      await client.query("UPDATE devicecontrol.data_requests SET status='processing' WHERE id=$1 AND status IN ('pending','processing')", [row.data_request_id]);
      await client.query(
        "INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome) VALUES($1,$2,'system',$3,'data_request.processing','data_request',$4,'started')",
        [randomUUID(), row.account_id, workerId, row.data_request_id],
      );
      return { id: row.id, dataRequestId: row.data_request_id, accountId: row.account_id, type: row.job_type, attempts: row.attempts, maxAttempts: row.max_attempts, workerId, leaseMs, lockedAt: row.locked_at };
    });
  }

  async renewDataRequestJobLease({job,now=new Date(),leaseMs=job.leaseMs??300000}) {
    const result=await this.pool.query("UPDATE devicecontrol.data_request_jobs SET locked_at=$3,updated_at=$3 WHERE id=$1 AND status='processing' AND locked_by=$2 AND locked_at>$3::timestamptz-($4::double precision*interval '1 millisecond') RETURNING id",[job.id,job.workerId,now,leaseMs]);
    return result.rowCount?{status:'renewed'}:{status:'lost'};
  }

  async deferDataRequestJob({job,availableAt,reason,now=new Date(),leaseMs=job.leaseMs??300000}) {
    if(!['storage_cleanup_required','upload_intents_pending'].includes(reason))throw new Error('Invalid worker deferral reason.');
    return this.transaction(async(client)=>{
      const updated=await client.query("UPDATE devicecontrol.data_request_jobs SET status='pending',attempts=GREATEST(attempts-1,0),available_at=$2,locked_at=NULL,locked_by=NULL,last_error_code=$3,updated_at=$5 WHERE id=$1 AND status='processing' AND locked_by=$4 AND locked_at>$5::timestamptz-($6::double precision*interval '1 millisecond') RETURNING data_request_id,account_id",[job.id,availableAt,reason,job.workerId,now,leaseMs]);
      if(!updated.rowCount)throw Object.assign(new Error('Job lease was lost.'),{code:'job_lease_lost'});
      await client.query("UPDATE devicecontrol.data_requests SET status='pending' WHERE id=$1 AND status='processing'",[updated.rows[0].data_request_id]);
      await client.query("INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome,safe_metadata) VALUES($1,$2,'system',$3,'data_request.deferred','data_request',$4,'pending',jsonb_build_object('code',$5::text))",[randomUUID(),updated.rows[0].account_id,job.workerId,updated.rows[0].data_request_id,reason]);
      return {status:'deferred'};
    });
  }

  async reapExhaustedJobs({ now = new Date(), leaseMs = 300000 }) {
    return this.transaction(async (client) => {
      const expired = await client.query(
        "SELECT id,data_request_id,account_id FROM devicecontrol.data_request_jobs WHERE status='processing' AND attempts>=max_attempts AND locked_at<=$1::timestamptz-($2::double precision * interval '1 millisecond') FOR UPDATE SKIP LOCKED",
        [now, leaseMs],
      );
      for (const job of expired.rows) {
        await client.query("UPDATE devicecontrol.data_request_jobs SET status='failed',locked_at=NULL,locked_by=NULL,last_error_code='worker_lease_exhausted',updated_at=$2 WHERE id=$1", [job.id, now]);
        await client.query("UPDATE devicecontrol.data_requests SET status='failed' WHERE id=$1 AND status='processing'", [job.data_request_id]);
        await client.query(
          "INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome,safe_metadata) VALUES($1,$2,'system','worker','data_request.lease_exhausted','data_request',$3,'failed','{}'::jsonb)",
          [randomUUID(), job.account_id, job.data_request_id],
        );
      }
      await client.query(`WITH expired AS (SELECT data_request_id FROM devicecontrol.data_request_artifacts
        WHERE expires_at<=$1 ORDER BY expires_at LIMIT 1000)
        DELETE FROM devicecontrol.data_request_artifacts a USING expired e WHERE a.data_request_id=e.data_request_id`, [now]);
      await client.query(`WITH expired AS (
        SELECT bucket_key FROM devicecontrol.rate_limit_buckets
        WHERE expires_at<=$1 ORDER BY expires_at LIMIT 1000
      ) DELETE FROM devicecontrol.rate_limit_buckets b USING expired e WHERE b.bucket_key=e.bucket_key`, [now]);
      await client.query(`WITH expired AS (SELECT id FROM devicecontrol.enrollment_challenges
        WHERE expires_at<=$1::timestamptz-interval '30 days' ORDER BY expires_at LIMIT 1000)
        DELETE FROM devicecontrol.enrollment_challenges c USING expired e WHERE c.id=e.id`, [now]);
      await client.query(`WITH expired AS (SELECT id FROM devicecontrol.device_events
        WHERE received_at<=$1::timestamptz-interval '90 days' ORDER BY received_at LIMIT 1000)
        DELETE FROM devicecontrol.device_events d USING expired e WHERE d.id=e.id`, [now]);
      await client.query(`WITH expired AS (SELECT s.id FROM devicecontrol.device_snapshots s
        WHERE s.received_at<=$1::timestamptz-interval '30 days'
          AND EXISTS (SELECT 1 FROM devicecontrol.device_snapshots newer WHERE newer.device_id=s.device_id AND newer.sequence>s.sequence)
        ORDER BY s.received_at LIMIT 1000)
        DELETE FROM devicecontrol.device_snapshots s USING expired e WHERE s.id=e.id`, [now]);
      await client.query(`WITH expired AS (SELECT id FROM devicecontrol.location_samples
        WHERE received_at<=$1::timestamptz-interval '7 days' ORDER BY received_at LIMIT 1000)
        DELETE FROM devicecontrol.location_samples l USING expired e WHERE l.id=e.id`, [now]);
      await client.query(`WITH expired AS (SELECT id FROM devicecontrol.notification_metadata_events
        WHERE received_at<=$1::timestamptz-interval '30 days' ORDER BY received_at LIMIT 1000)
        DELETE FROM devicecontrol.notification_metadata_events n USING expired e WHERE n.id=e.id`, [now]);
      await client.query(`WITH expired AS (SELECT s.id FROM devicecontrol.installed_app_snapshots s
        WHERE s.received_at<=$1::timestamptz-interval '30 days'
          AND EXISTS (SELECT 1 FROM devicecontrol.installed_app_snapshots newer WHERE newer.device_id=s.device_id AND newer.sequence>s.sequence)
        ORDER BY s.received_at LIMIT 1000)
        DELETE FROM devicecontrol.installed_app_records r USING expired e WHERE r.snapshot_id=e.id`, [now]);
      await client.query(`WITH expired AS (SELECT s.id FROM devicecontrol.installed_app_snapshots s
        WHERE s.received_at<=$1::timestamptz-interval '30 days'
          AND EXISTS (SELECT 1 FROM devicecontrol.installed_app_snapshots newer WHERE newer.device_id=s.device_id AND newer.sequence>s.sequence)
        ORDER BY s.received_at LIMIT 1000)
        DELETE FROM devicecontrol.installed_app_snapshots s USING expired e WHERE s.id=e.id`, [now]);
      return expired.rowCount;
    });
  }

  async completeExportJob({ job, payload, now = new Date(), artifactTtlMs = 7 * 86400000, leaseMs = job.leaseMs ?? 300000 }) {
    return this.transaction(async (client) => {
      const account=await client.query("SELECT id FROM devicecontrol.accounts WHERE id=$1 AND status='active' AND deletion_requested_at IS NULL FOR UPDATE",[job.accountId]);
      if(!account.rowCount)throw Object.assign(new Error('Account deletion has already been requested.'),{code:'account_deletion_requested'});
      const lock = await client.query("SELECT id FROM devicecontrol.data_request_jobs WHERE id=$1 AND status='processing' AND locked_by=$2 AND locked_at>$3::timestamptz-($4::double precision*interval '1 millisecond') FOR UPDATE", [job.id, job.workerId, now, leaseMs]);
      if (!lock.rowCount) throw Object.assign(new Error('Job lease was lost.'), { code: 'job_lease_lost' });
      const expiresAt = new Date(new Date(now).getTime() + artifactTtlMs);
      await client.query(
        'INSERT INTO devicecontrol.data_request_artifacts(data_request_id,account_id,payload,expires_at) VALUES($1,$2,$3::jsonb,$4) ON CONFLICT(data_request_id) DO UPDATE SET payload=EXCLUDED.payload,expires_at=EXCLUDED.expires_at,created_at=now()',
        [job.dataRequestId, job.accountId, JSON.stringify(payload), expiresAt],
      );
      await client.query("UPDATE devicecontrol.data_requests SET status='completed',completed_at=$2 WHERE id=$1", [job.dataRequestId, now]);
      await client.query("UPDATE devicecontrol.data_request_jobs SET status='completed',locked_at=NULL,locked_by=NULL,updated_at=$2,completed_at=$2,last_error_code=NULL WHERE id=$1", [job.id, now]);
      await client.query(
        "INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome) VALUES($1,$2,'system',$3,'data_request.export.completed','data_request',$4,'success')",
        [randomUUID(), job.accountId, job.workerId, job.dataRequestId],
      );
    });
  }

  async completeDeleteJob({ job, now = new Date(), leaseMs = job.leaseMs ?? 300000 }) {
    return this.transaction(async (client) => {
      const lock = await client.query("SELECT id FROM devicecontrol.data_request_jobs WHERE id=$1 AND status='processing' AND locked_by=$2 AND locked_at>$3::timestamptz-($4::double precision*interval '1 millisecond') FOR UPDATE", [job.id, job.workerId, now, leaseMs]);
      if (!lock.rowCount) throw Object.assign(new Error('Job lease was lost.'), { code: 'job_lease_lost' });
      const account = await client.query("SELECT id,deletion_requested_at FROM devicecontrol.accounts WHERE id=$1 AND status='active' FOR UPDATE", [job.accountId]);
      if (!account.rowCount || !account.rows[0].deletion_requested_at) throw Object.assign(new Error('Account deletion was not requested.'), { code: 'account_unavailable' });
      const files = await client.query('SELECT count(*)::int AS count FROM devicecontrol.user_files WHERE account_id=$1 AND deleted_at IS NULL', [job.accountId]);
      const intents = await client.query('SELECT count(*)::int AS count FROM devicecontrol.upload_intents WHERE account_id=$1', [job.accountId]);
      if (Number(files.rows[0].count) > 0 || Number(intents.rows[0].count) > 0) throw Object.assign(new Error('Object storage cleanup must be configured before account deletion.'), { code: 'storage_cleanup_required' });
      await client.query('DELETE FROM devicecontrol.user_files WHERE account_id=$1', [job.accountId]);
      const devices = (await client.query('SELECT id FROM devicecontrol.devices WHERE account_id=$1', [job.accountId])).rows.map((r) => r.id);
      await client.query('DELETE FROM devicecontrol.enrollment_challenges WHERE account_id=$1', [job.accountId]);
      if (devices.length) {
        await client.query('DELETE FROM devicecontrol.device_credentials WHERE device_id=ANY($1::uuid[])', [devices]);
        await client.query('DELETE FROM devicecontrol.device_credential_families WHERE device_id=ANY($1::uuid[])', [devices]);
        await client.query('DELETE FROM devicecontrol.upload_intents WHERE account_id=$1', [job.accountId]);
        await client.query('DELETE FROM devicecontrol.notification_metadata_events WHERE device_id=ANY($1::uuid[])', [devices]);
        await client.query('DELETE FROM devicecontrol.notification_app_allowlists WHERE device_id=ANY($1::uuid[])', [devices]);
        await client.query('DELETE FROM devicecontrol.location_samples WHERE device_id=ANY($1::uuid[])', [devices]);
        await client.query('DELETE FROM devicecontrol.installed_app_snapshots WHERE device_id=ANY($1::uuid[])', [devices]);
        await client.query('DELETE FROM devicecontrol.device_events WHERE device_id=ANY($1::uuid[])', [devices]);
        await client.query('DELETE FROM devicecontrol.device_snapshots WHERE device_id=ANY($1::uuid[])', [devices]);
        await client.query('DELETE FROM devicecontrol.device_permission_states WHERE device_id=ANY($1::uuid[])', [devices]);
        await client.query('DELETE FROM devicecontrol.device_consent_receipts WHERE device_id=ANY($1::uuid[])', [devices]);
        await client.query('DELETE FROM devicecontrol.capability_grants WHERE device_id=ANY($1::uuid[])', [devices]);
        await client.query('DELETE FROM devicecontrol.devices WHERE id=ANY($1::uuid[])', [devices]);
      }
      await client.query('DELETE FROM devicecontrol.data_request_artifacts WHERE account_id=$1', [job.accountId]);
      await client.query("UPDATE devicecontrol.security_audit_events SET actor_id='redacted',target_id='redacted',safe_metadata='{}'::jsonb WHERE account_id=$1", [job.accountId]);
      await client.query("UPDATE devicecontrol.data_requests SET requested_by_user_id='redacted' WHERE account_id=$1", [job.accountId]);
      await client.query("UPDATE devicecontrol.data_request_jobs SET status='failed',last_error_code='account_deleted',locked_at=NULL,locked_by=NULL,updated_at=$2 WHERE account_id=$1 AND id<>$3 AND status IN ('pending','processing')", [job.accountId, now, job.id]);
      await client.query("UPDATE devicecontrol.data_requests SET status='failed' WHERE account_id=$1 AND id<>$2 AND status IN ('pending','processing')", [job.accountId, job.dataRequestId]);
      await client.query('DELETE FROM devicecontrol.account_members WHERE account_id=$1', [job.accountId]);
      await client.query("DELETE FROM devicecontrol.rate_limit_buckets WHERE bucket_key LIKE ANY(ARRAY['owner:'||$1||':%','admin:'||$1||':%','reader:'||$1||':%','device:'||$1||':%','user:'||$1||':%'])", [job.accountId]);
      await client.query("UPDATE devicecontrol.accounts SET status='deleted',name='',deleted_at=$2,collection_paused_at=$2,collection_pause_updated_at=$2,collection_pause_version=collection_pause_version+1,collection_pause_actor_id=NULL WHERE id=$1", [job.accountId, now]);
      await client.query("UPDATE devicecontrol.data_requests SET status='completed',completed_at=$2 WHERE id=$1", [job.dataRequestId, now]);
      await client.query("UPDATE devicecontrol.data_request_jobs SET status='completed',locked_at=NULL,locked_by=NULL,updated_at=$2,completed_at=$2,last_error_code=NULL WHERE id=$1", [job.id, now]);
    });
  }

  async failDataRequestJob({ job, errorCode, now = new Date(), baseDelayMs = 30000, leaseMs = job.leaseMs ?? 300000 }) {
    const safeCode = String(errorCode ?? 'worker_error').replace(/[^a-z0-9_-]/gi, '_').slice(0, 80) || 'worker_error';
    return this.transaction(async (client) => {
      const result = await client.query("SELECT attempts,max_attempts FROM devicecontrol.data_request_jobs WHERE id=$1 AND status='processing' AND locked_by=$2 AND locked_at>$3::timestamptz-($4::double precision*interval '1 millisecond') FOR UPDATE", [job.id, job.workerId, now, leaseMs]);
      const row = result.rows[0];
      if (!row) return { status: 'lease_lost' };
      const terminal = row.attempts >= row.max_attempts;
      const delay = Math.min(3600000, baseDelayMs * (2 ** Math.max(0, row.attempts - 1)));
      await client.query('UPDATE devicecontrol.data_request_jobs SET status=$2,available_at=$3,locked_at=NULL,locked_by=NULL,last_error_code=$4,updated_at=$5 WHERE id=$1', [job.id, terminal ? 'failed' : 'pending', new Date(new Date(now).getTime() + delay), safeCode, now]);
      await client.query("UPDATE devicecontrol.data_requests SET status=$2 WHERE id=$1", [job.dataRequestId, terminal ? 'failed' : 'pending']);
      await client.query(
        "INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome,safe_metadata) VALUES($1,$2,'system',$3,'data_request.failed','data_request',$4,$5,jsonb_build_object('code',$6::text))",
        [randomUUID(), job.accountId, job.workerId, job.dataRequestId, terminal ? 'terminal' : 'retry_scheduled', safeCode],
      );
      return { status: terminal ? 'failed' : 'retry_scheduled', delayMs: delay };
    });
  }
}

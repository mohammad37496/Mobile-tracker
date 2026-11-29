import { randomUUID } from 'node:crypto';
import { getDatabasePool } from './pool.mjs';
import { NOTIFICATION_DISCLOSURE_VERSION } from '../core/notification-metadata.mjs';

const q = (value) => value;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const isCanonicalIsoTimestamp = (value) => typeof value === 'string' && Number.isFinite(Date.parse(value)) && new Date(Date.parse(value)).toISOString() === value;
export const hasCurrentPrivacyNotice = ({version,acceptedAt,requiredVersion,now}) => typeof requiredVersion === 'string' && requiredVersion.trim().length > 0 &&
  version === requiredVersion && isCanonicalIsoTimestamp(acceptedAt) && Date.parse(acceptedAt) <= Date.parse(now) + 5 * 60 * 1000;
export function decodePageCursor(cursor) {
  if (cursor == null || cursor === '') return null;
  try {
    if (typeof cursor !== 'string' || cursor.length > 512) throw new Error('Invalid cursor length.');
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
    const at = value?.at;
    if (!value || !UUID_PATTERN.test(value.id) || typeof at !== 'string' || !Number.isFinite(Date.parse(at))) throw new Error('Invalid cursor payload.');
    return { at, id: value.id };
  } catch {
    throw Object.assign(new Error('Pagination cursor is invalid.'), { status: 400, code: 'invalid_cursor' });
  }
}
export const cursorTimestampSql = (column) => `to_char(${column} AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS cursor_at`;
export function encodePageCursor(row, timestampColumn) {
  return Buffer.from(JSON.stringify({ at: row[timestampColumn], id: row.id })).toString('base64url');
}
const mapDevice = (row) => row && ({
  id: row.id, accountId: row.account_id, installationId: row.installation_id,
  name: row.label, label: row.label, assetCode: row.asset_code ?? null, manufacturer: row.manufacturer, model: row.model,
  androidVersion: row.android_version, androidSdk: row.android_sdk, appVersion: row.app_version, status: row.status,
  lastSeenAt: row.last_seen_at, createdAt: row.created_at,
  batteryPercent: row.battery_percent == null ? null : Number(row.battery_percent),
  charging: row.charging == null ? null : row.charging,
  batteryObservedAt: row.battery_observed_at ?? null,
  syncIntervalMinutes: Number(row.sync_interval_minutes ?? 15),
  syncRequestedAt: row.sync_requested_at ?? null,
});
const deviceHealthAuthorizationSql = (deviceAlias, grantVersionParam, consentVersionParam, privacyVersionParam) => `EXISTS (
  SELECT 1 FROM devicecontrol.accounts a
  JOIN devicecontrol.capability_grants g ON g.device_id=${deviceAlias}.id AND g.capability='device_health'
  JOIN devicecontrol.device_consent_receipts c ON c.device_id=g.device_id AND c.capability=g.capability
  WHERE a.id=${deviceAlias}.account_id AND a.status='active' AND a.deleted_at IS NULL
    AND a.deletion_requested_at IS NULL AND a.collection_paused_at IS NULL
    AND ${deviceAlias}.status='active'
    AND ${deviceAlias}.privacy_notice_version=${privacyVersionParam}
    AND ${deviceAlias}.privacy_notice_accepted_at IS NOT NULL
    AND ${deviceAlias}.privacy_notice_accepted_at<=now()+interval '5 minutes'
    AND g.enabled=true AND g.grant_version=${grantVersionParam}
    AND c.enabled=true AND c.consent_version=${consentVersionParam} AND c.os_permission_state='not_required'
)`;

export class PostgresRepository {
  constructor(pool = null) { this._pool = pool; }
  get pool() { this._pool ??= getDatabasePool(); return this._pool; }
  async transaction(work) {
    const client = await this.pool.connect();
    try { await client.query('BEGIN'); const value = await work(client); await client.query('COMMIT'); return value; }
    catch (error) { await client.query('ROLLBACK'); throw error; }
    finally { client.release(); }
  }
  async isActiveAccountMember({accountId,userId,role,credentialVersion}) {
    if(role!=='owner'&&(!['admin','reader'].includes(role)||typeof credentialVersion!=='string'))return false;
    const {rows}=await this.pool.query(`SELECT 1 FROM devicecontrol.accounts a JOIN devicecontrol.account_members m ON m.account_id=a.id
      LEFT JOIN devicecontrol.account_member_credentials c ON c.account_id=m.account_id AND c.user_id=m.user_id AND c.role=m.role
      WHERE a.id=$1 AND a.status='active' AND a.deleted_at IS NULL AND m.user_id=$2 AND m.role=$3
        AND ($3='owner' OR a.deletion_requested_at IS NULL)
        AND ($3='owner' OR to_char(c.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"')=$4)`,[accountId,userId,role,credentialVersion??null]); return rows.length>0;
  }
  async findAccountMemberCredential({accountId,username}) {
    const normalized=String(username??'').toLowerCase();
    const {rows}=await this.pool.query(`SELECT m.user_id,m.role,c.username,c.password_hash,
        to_char(c.updated_at AT TIME ZONE 'UTC','YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS credential_version
      FROM devicecontrol.accounts a JOIN devicecontrol.account_members m ON m.account_id=a.id
      JOIN devicecontrol.account_member_credentials c ON c.account_id=m.account_id AND c.user_id=m.user_id AND c.role=m.role
      WHERE a.id=$1 AND a.status='active' AND a.deleted_at IS NULL AND a.deletion_requested_at IS NULL AND m.role IN ('admin','reader') AND c.username=$2 LIMIT 1`,[accountId,normalized]);
    const row=rows[0];return row?{userId:row.user_id,role:row.role,username:row.username,passwordHash:row.password_hash,credentialVersion:row.credential_version}:null;
  }
  async listAccountMembers({accountId,actorUserId}) {
    const {rows}=await this.pool.query(`SELECT m.user_id,m.role,m.created_at,c.username,c.updated_at credential_updated_at
      FROM devicecontrol.accounts a JOIN devicecontrol.account_members actor ON actor.account_id=a.id AND actor.user_id=$2 AND actor.role='owner'
      JOIN devicecontrol.account_members m ON m.account_id=a.id AND m.role IN ('admin','reader')
      LEFT JOIN devicecontrol.account_member_credentials c ON c.account_id=m.account_id AND c.user_id=m.user_id AND c.role=m.role
      WHERE a.id=$1 AND a.status='active' AND a.deleted_at IS NULL AND a.deletion_requested_at IS NULL ORDER BY m.created_at,m.user_id`,[accountId,actorUserId]);
    return rows.map(row=>({userId:row.user_id,role:row.role,username:row.username??null,credentialConfigured:Boolean(row.username),createdAt:row.created_at,updatedAt:row.credential_updated_at??null}));
  }
  async upsertAccountMemberCredentialAtomically({accountId,actorUserId,userId,username,role,passwordHash,now=new Date().toISOString()}) {
    try {
      return await this.transaction(async(c)=>{
        const account=await c.query("SELECT id FROM devicecontrol.accounts WHERE id=$1 AND status='active' AND deleted_at IS NULL AND deletion_requested_at IS NULL FOR UPDATE",[accountId]);
        if(!account.rowCount)return {status:'not_found'};
        const owner=await c.query("SELECT 1 FROM devicecontrol.account_members WHERE account_id=$1 AND user_id=$2 AND role='owner' FOR SHARE",[accountId,actorUserId]);
        if(!owner.rowCount)return {status:'forbidden'};
        const prior=await c.query('SELECT role FROM devicecontrol.account_members WHERE account_id=$1 AND user_id=$2 FOR UPDATE',[accountId,userId]);
        if(prior.rows[0]?.role==='owner')return {status:'owner_protected'};
        const priorCredential=await c.query('SELECT password_hash FROM devicecontrol.account_member_credentials WHERE account_id=$1 AND user_id=$2 FOR UPDATE',[accountId,userId]);
        const nextHash=passwordHash??priorCredential.rows[0]?.password_hash;
        if(!nextHash)return {status:'password_required'};
        const membership=await c.query(`INSERT INTO devicecontrol.account_members(account_id,user_id,role,created_at)
          VALUES($1,$2,$3,$4) ON CONFLICT(account_id,user_id) DO UPDATE SET role=EXCLUDED.role
          WHERE devicecontrol.account_members.role IN ('admin','reader') RETURNING user_id,role,created_at`,[accountId,userId,role,now]);
        if(!membership.rowCount)return {status:'owner_protected'};
        await c.query(`INSERT INTO devicecontrol.account_member_credentials(account_id,user_id,role,username,password_hash,created_at,updated_at)
          VALUES($1,$2,$3,$4,$5,$6,$6) ON CONFLICT(account_id,user_id) DO UPDATE SET
          role=EXCLUDED.role,username=EXCLUDED.username,password_hash=EXCLUDED.password_hash,
          updated_at=GREATEST(EXCLUDED.updated_at,devicecontrol.account_member_credentials.updated_at+interval '1 microsecond')`,
        [accountId,userId,role,username,nextHash,now]);
        const created=!prior.rowCount;
        await c.query(`INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome,safe_metadata,created_at)
          VALUES($1,$2,'user',$3,$4,'account_member',$5,'success',jsonb_build_object('role',$6::text,'username',$7::text),$8::timestamptz)`,
        [randomUUID(),accountId,actorUserId,created?'account.member.created':'account.member.updated',userId,role,username,now]);
        return {status:created?'created':'updated',member:{userId,role,username,createdAt:membership.rows[0].created_at,updatedAt:now}};
      });
    } catch(error) {
      if(error?.code==='23505')return {status:'username_taken'};
      throw error;
    }
  }
  async revokeAccountMemberAtomically({accountId,actorUserId,userId,now=new Date().toISOString()}) {
    return this.transaction(async(c)=>{
      const account=await c.query("SELECT id FROM devicecontrol.accounts WHERE id=$1 AND status='active' AND deleted_at IS NULL AND deletion_requested_at IS NULL FOR UPDATE",[accountId]);
      if(!account.rowCount)return {status:'not_found'};
      const owner=await c.query("SELECT 1 FROM devicecontrol.account_members WHERE account_id=$1 AND user_id=$2 AND role='owner' FOR SHARE",[accountId,actorUserId]);
      if(!owner.rowCount)return {status:'forbidden'};
      const target=await c.query('SELECT role FROM devicecontrol.account_members WHERE account_id=$1 AND user_id=$2 FOR UPDATE',[accountId,userId]);
      if(!target.rowCount)return {status:'not_found'};
      if(target.rows[0].role==='owner')return {status:'owner_protected'};
      if(!['admin','reader'].includes(target.rows[0].role))return {status:'not_found'};
      await c.query('DELETE FROM devicecontrol.account_members WHERE account_id=$1 AND user_id=$2',[accountId,userId]);
      await c.query(`INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome,created_at)
        VALUES($1,$2,'user',$3,'account.member.revoked','account_member',$4,'success',$5::timestamptz)`,[randomUUID(),accountId,actorUserId,userId,now]);
      return {status:'revoked'};
    });
  }
  async getAccountCollectionSettings({accountId}) {
    const {rows}=await this.pool.query(`SELECT status,deletion_requested_at,collection_paused_at,collection_pause_updated_at,collection_pause_version
      FROM devicecontrol.accounts WHERE id=$1`,[accountId]);
    const row=rows[0];
    return row?{status:row.status,deletionRequested:Boolean(row.deletion_requested_at),collectionPaused:Boolean(row.collection_paused_at),
      version:Number(row.collection_pause_version),updatedAt:row.collection_pause_updated_at}:null;
  }
  async setAccountCollectionPauseAtomically({accountId,userId,collectionPaused,expectedVersion,now=new Date()}) {
    if(typeof collectionPaused!=='boolean'||!Number.isSafeInteger(expectedVersion)||expectedVersion<0||expectedVersion>2147483647)throw Object.assign(new Error('Invalid collection pause update.'),{status:400,code:'invalid_collection_pause'});
    return this.transaction(async(c)=>{
      const {rows}=await c.query(`SELECT status,deletion_requested_at,collection_paused_at,collection_pause_updated_at,collection_pause_version
        FROM devicecontrol.accounts WHERE id=$1 FOR UPDATE`,[accountId]);
      const account=rows[0];
      if(!account||account.status!=='active')return {status:'unavailable'};
      const owner=await c.query("SELECT 1 FROM devicecontrol.account_members WHERE account_id=$1 AND user_id=$2 AND role='owner' FOR SHARE",[accountId,userId]);
      if(!owner.rowCount)return {status:'forbidden'};
      if(account.deletion_requested_at)return {status:'deletion_requested'};
      const currentPaused=Boolean(account.collection_paused_at);
      const currentVersion=Number(account.collection_pause_version);
      if(currentVersion!==expectedVersion)return {status:'stale',collectionPaused:currentPaused,deletionRequested:Boolean(account.deletion_requested_at),version:currentVersion};
      if(currentPaused===collectionPaused)return {status:'unchanged',collectionPaused:currentPaused,deletionRequested:Boolean(account.deletion_requested_at),version:currentVersion,updatedAt:account.collection_pause_updated_at};
      const updated=await c.query(`UPDATE devicecontrol.accounts SET collection_paused_at=CASE WHEN $2::boolean THEN $3::timestamptz ELSE NULL::timestamptz END,
        collection_pause_updated_at=$3::timestamptz,collection_pause_version=collection_pause_version+1,collection_pause_actor_id=$4
        WHERE id=$1 RETURNING collection_paused_at,collection_pause_updated_at,collection_pause_version`,[accountId,collectionPaused,now,userId]);
      const row=updated.rows[0];
      await c.query(`INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome,safe_metadata,created_at)
        VALUES($1,$2::uuid,'user',$3,$4,'account',$2::text,'success',jsonb_build_object('collection_paused',$5::boolean,'version',$6::integer),$7::timestamptz)`,
      [randomUUID(),accountId,userId,collectionPaused?'account.collection_paused':'account.collection_resumed',collectionPaused,Number(row.collection_pause_version),now]);
      if(collectionPaused)await c.query('DELETE FROM devicecontrol.device_push_tokens WHERE account_id=$1',[accountId]);
      return {status:'updated',collectionPaused:Boolean(row.collection_paused_at),deletionRequested:Boolean(account.deletion_requested_at),version:Number(row.collection_pause_version),updatedAt:row.collection_pause_updated_at};
    });
  }
  async findCredentialByAccessTokenHash(hash) {
    const { rows } = await this.pool.query(`SELECT c.*, f.status family_status, f.generation family_generation,
      f.revoked_at family_revoked_at, d.account_id, d.status device_status, d.credential_generation device_credential_generation
      FROM devicecontrol.device_credentials c JOIN devicecontrol.device_credential_families f ON f.id=c.family_id
      JOIN devicecontrol.devices d ON d.id=c.device_id
      WHERE c.access_token_hash=$1 AND c.revoked_at IS NULL AND c.rotated_at IS NULL
        AND c.access_expires_at>now() AND c.generation=f.generation
        AND f.status='active' AND f.revoked_at IS NULL
        AND d.status='active' AND c.generation=d.credential_generation
      LIMIT 1`, [hash]);
    const r = rows[0]; return r ? { familyId:r.family_id, generation:r.generation, familyGeneration:r.family_generation,
      familyStatus:r.family_status, familyRevokedAt:r.family_revoked_at, deviceStatus:r.device_status,
      deviceCredentialGeneration:r.device_credential_generation, accountId:r.account_id, deviceId:r.device_id,
      revokedAt:r.revoked_at, rotatedAt:r.rotated_at, accessExpiresAt:r.access_expires_at } : null;
  }
  async createCredentialFamilyAtomically(record) {
    return this.transaction(async (c) => {
      const generation=(await c.query("SELECT credential_generation FROM devicecontrol.devices WHERE id=$1 AND account_id=$2 AND status='active' FOR UPDATE",[record.deviceId,record.accountId])).rows[0]?.credential_generation;
      if(!generation)throw new Error('Active device not found for credential issuance.');
      await c.query("UPDATE devicecontrol.device_credential_families SET status='revoked',revoked_at=now() WHERE device_id=$1 AND status='active'", [record.deviceId]);
      const { rows } = await c.query('INSERT INTO devicecontrol.device_credential_families(id,device_id,generation,status,created_at) VALUES($1,$2,1,\'active\',$3) RETURNING id', [record.familyId,record.deviceId,record.createdAt]);
      await c.query(`INSERT INTO devicecontrol.device_credentials(id,family_id,device_id,generation,access_token_hash,refresh_token_hash,access_expires_at,refresh_expires_at,created_at)
        VALUES($1,$2,$3,1,$4,$5,$6,$7,$8)`, [randomUUID(),rows[0].id,record.deviceId,record.accessTokenHash,record.refreshTokenHash,record.accessExpiresAt,record.refreshExpiresAt,record.createdAt]);
      await c.query('UPDATE devicecontrol.device_credential_families SET generation=$2 WHERE id=$1',[rows[0].id,generation]);
      await c.query('UPDATE devicecontrol.device_credentials SET generation=$2 WHERE family_id=$1 AND access_token_hash=$3',[rows[0].id,generation,record.accessTokenHash]);
    });
  }
  async enrollPasswordAuthenticatedDeviceAtomically(input) {
    if(!hasCurrentPrivacyNotice({version:input.privacyNoticeVersion,acceptedAt:input.privacyNoticeAcceptedAt,requiredVersion:input.requiredPrivacyNoticeVersion??'privacy-notice-v3',now:input.now}))return {status:'privacy_notice_required'};
    return this.transaction(async(c)=>{
      const owner=await c.query("SELECT a.id FROM devicecontrol.accounts a JOIN devicecontrol.account_members m ON m.account_id=a.id WHERE a.id=$1 AND a.status='active' AND a.deleted_at IS NULL AND a.deletion_requested_at IS NULL AND m.user_id=$2 AND m.role='owner' FOR UPDATE OF a",[input.accountId,input.userId]);
      if(!owner.rowCount)return {status:'unavailable'};
      const d=input.deviceInfo;
      const priorDevice=await c.query("SELECT id,privacy_notice_version FROM devicecontrol.devices WHERE account_id=$1 AND installation_id=$2 AND status<>'deleted' FOR UPDATE",[input.accountId,input.installationId]);
      const enrolled=await c.query(`INSERT INTO devicecontrol.devices(id,account_id,installation_id,label,manufacturer,model,android_version,android_sdk,app_version,status,privacy_notice_version,privacy_notice_accepted_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,'active',$10,$11) ON CONFLICT(account_id,installation_id) DO UPDATE SET
        label=EXCLUDED.label,manufacturer=EXCLUDED.manufacturer,model=EXCLUDED.model,android_version=EXCLUDED.android_version,android_sdk=EXCLUDED.android_sdk,app_version=EXCLUDED.app_version,status='active',credential_generation=devicecontrol.devices.credential_generation+1,revoked_at=NULL,
        privacy_notice_version=EXCLUDED.privacy_notice_version,
        privacy_notice_accepted_at=CASE WHEN devicecontrol.devices.privacy_notice_version=EXCLUDED.privacy_notice_version AND devicecontrol.devices.privacy_notice_accepted_at IS NOT NULL THEN devicecontrol.devices.privacy_notice_accepted_at ELSE EXCLUDED.privacy_notice_accepted_at END
        WHERE devicecontrol.devices.status<>'deleted' RETURNING id,credential_generation`,[randomUUID(),input.accountId,input.installationId,input.label,d.manufacturer,d.model,d.androidVersion,d.androidSdk,d.appVersion,input.privacyNoticeVersion,input.now]);
      if(!enrolled.rowCount)return {status:'unavailable'};
      const deviceId=enrolled.rows[0].id,generation=enrolled.rows[0].credential_generation;
      await c.query("UPDATE devicecontrol.device_credential_families SET status='revoked',revoked_at=$2 WHERE device_id=$1 AND status='active'",[deviceId,input.now]);
      await c.query('UPDATE devicecontrol.device_credentials SET revoked_at=$2 WHERE device_id=$1 AND revoked_at IS NULL',[deviceId,input.now]);
      await c.query('INSERT INTO devicecontrol.device_credential_families(id,device_id,generation,status,created_at) VALUES($1,$2,$3,\'active\',$4)',[input.credential.familyId,deviceId,generation,input.now]);
      await c.query(`INSERT INTO devicecontrol.device_credentials(id,family_id,device_id,generation,access_token_hash,refresh_token_hash,access_expires_at,refresh_expires_at,created_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[randomUUID(),input.credential.familyId,deviceId,generation,input.credential.accessTokenHash,input.credential.refreshTokenHash,input.credential.accessExpiresAt,input.credential.refreshExpiresAt,input.now]);
      await c.query(`INSERT INTO devicecontrol.device_consent_receipts(device_id,capability,consent_version,enabled,state_version,os_permission_state,user_action_at,received_at)
        VALUES($1,'device_health',$2,false,0,'unknown',$3,$3)
        ON CONFLICT(device_id,capability) DO UPDATE SET consent_version=EXCLUDED.consent_version,enabled=false,
          state_version=devicecontrol.device_consent_receipts.state_version+1,os_permission_state='unknown',
          user_action_at=EXCLUDED.user_action_at,received_at=EXCLUDED.received_at`,[deviceId,input.consentVersion,input.now]);
      await c.query(`INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome,created_at) VALUES($1,$2,'user',$3,'device.password_login_enrolled','device',$4,'success',$5)`,[randomUUID(),input.accountId,input.userId,deviceId,input.now]);
      if(priorDevice.rows[0]?.privacy_notice_version!==input.privacyNoticeVersion)await c.query(`INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome,safe_metadata,created_at)
        VALUES($1,$2,'device',$3,'device.privacy_notice.accepted','device',$3,'success',jsonb_build_object('version',$4::text),now())`,[randomUUID(),input.accountId,deviceId,input.privacyNoticeVersion]);
      return {status:'enrolled',deviceId};
    });
  }
  async createEnrollmentChallengeAtomically(challenge) {
    await this.transaction(async(c)=>{
      const account=await c.query("SELECT id FROM devicecontrol.accounts WHERE id=$1 AND status='active' AND deletion_requested_at IS NULL FOR UPDATE",[challenge.accountId]);
      if(!account.rowCount)throw Object.assign(new Error('Account is unavailable for new enrollment.'),{code:'account_deletion_requested',status:409});
      await c.query(`INSERT INTO devicecontrol.enrollment_challenges(id,account_id,label,challenge_hash,approval_code_verifier,expires_at,attempt_limit,created_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`, [challenge.id,challenge.accountId,challenge.label,challenge.challengeHash,challenge.approvalCodeVerifier,challenge.expiresAt,challenge.attemptLimit,challenge.createdAt]);
      await c.query(`INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome)
        VALUES($1,$2,'system','api','device.enrollment_challenge.created','enrollment_challenge',$3,'success')`,[randomUUID(),challenge.accountId,challenge.id]);
    });
  }
  async redeemEnrollmentChallengeAtomically(input) {
    if(!hasCurrentPrivacyNotice({version:input.privacyNoticeVersion,acceptedAt:input.privacyNoticeAcceptedAt,requiredVersion:input.requiredPrivacyNoticeVersion??'privacy-notice-v3',now:input.now}))return {status:'privacy_notice_required'};
    return this.transaction(async (c) => {
      const hint = await c.query('SELECT account_id FROM devicecontrol.enrollment_challenges WHERE challenge_hash=$1', [input.challengeHash]);
      const hintedAccountId=hint.rows[0]?.account_id;
      if(!hintedAccountId)return {status:'invalid'};
      const account=await c.query("SELECT id FROM devicecontrol.accounts WHERE id=$1 AND status='active' AND deletion_requested_at IS NULL FOR UPDATE",[hintedAccountId]);
      if(!account.rowCount)return {status:'invalid'};
      const found = await c.query('SELECT * FROM devicecontrol.enrollment_challenges WHERE challenge_hash=$1 AND account_id=$2 FOR UPDATE', [input.challengeHash,hintedAccountId]);
      const ch = found.rows[0];
      if (!ch || ch.consumed_at || ch.locked_at || new Date(ch.expires_at) <= new Date(input.now)) return { status:'invalid' };
      if (ch.attempt_count >= input.attemptLimit) return { status:'locked' };
      if (ch.approval_code_verifier !== input.approvalCodeVerifier) {
        const next = ch.attempt_count + 1;
        await c.query('UPDATE devicecontrol.enrollment_challenges SET attempt_count=$2,locked_at=CASE WHEN $2 >= attempt_limit THEN $3 ELSE NULL END WHERE id=$1', [ch.id,next,input.now]);
        return { status: next >= ch.attempt_limit ? 'locked' : 'invalid' };
      }
      const deviceId = randomUUID();
      const d = input.deviceInfo;
      const priorDevice=await c.query("SELECT id,privacy_notice_version FROM devicecontrol.devices WHERE account_id=$1 AND installation_id=$2 AND status<>'deleted' FOR UPDATE",[ch.account_id,input.installationId]);
      const enrolled = await c.query(`INSERT INTO devicecontrol.devices(id,account_id,installation_id,manufacturer,model,android_version,android_sdk,app_version,status,privacy_notice_version,privacy_notice_accepted_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,'active',$9,$10) ON CONFLICT(account_id,installation_id) DO UPDATE SET
        manufacturer=EXCLUDED.manufacturer,model=EXCLUDED.model,android_version=EXCLUDED.android_version,android_sdk=EXCLUDED.android_sdk,app_version=EXCLUDED.app_version,status='active',credential_generation=devicecontrol.devices.credential_generation+1,revoked_at=NULL,
        privacy_notice_version=EXCLUDED.privacy_notice_version,
        privacy_notice_accepted_at=CASE WHEN devicecontrol.devices.privacy_notice_version=EXCLUDED.privacy_notice_version AND devicecontrol.devices.privacy_notice_accepted_at IS NOT NULL THEN devicecontrol.devices.privacy_notice_accepted_at ELSE EXCLUDED.privacy_notice_accepted_at END
        WHERE devicecontrol.devices.status<>'deleted'
        RETURNING id`, [deviceId,ch.account_id,input.installationId,d.manufacturer,d.model,d.androidVersion,d.androidSdk,d.appVersion,input.privacyNoticeVersion,input.now]);
      if(!enrolled.rowCount)return {status:'invalid'};
      const actualDeviceId=enrolled.rows[0].id;
      await c.query('UPDATE devicecontrol.devices SET label=$2 WHERE id=$1',[actualDeviceId,ch.label]);
      await c.query("UPDATE devicecontrol.device_credential_families SET status='revoked',revoked_at=$2 WHERE device_id=$1 AND status='active'", [actualDeviceId,input.now]);
      const generation = (await c.query('SELECT credential_generation FROM devicecontrol.devices WHERE id=$1', [actualDeviceId])).rows[0].credential_generation;
      await c.query('INSERT INTO devicecontrol.device_credential_families(id,device_id,generation,status,created_at) VALUES($1,$2,$3,\'active\',$4)', [input.credential.familyId,actualDeviceId,generation,input.now]);
      await c.query(`INSERT INTO devicecontrol.device_credentials(id,family_id,device_id,generation,access_token_hash,refresh_token_hash,access_expires_at,refresh_expires_at,created_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`, [randomUUID(),input.credential.familyId,actualDeviceId,generation,input.credential.accessTokenHash,input.credential.refreshTokenHash,input.credential.accessExpiresAt,input.credential.refreshExpiresAt,input.now]);
      await c.query('UPDATE devicecontrol.enrollment_challenges SET consumed_at=$2 WHERE id=$1', [ch.id,input.now]);
      await c.query(`INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome)
        VALUES($1,$2,'device',$3,'device.enrolled','device',$4,'success')`,[randomUUID(),ch.account_id,actualDeviceId,actualDeviceId]);
      if(priorDevice.rows[0]?.privacy_notice_version!==input.privacyNoticeVersion)await c.query(`INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome,safe_metadata,created_at)
        VALUES($1,$2,'device',$3,'device.privacy_notice.accepted','device',$3,'success',jsonb_build_object('version',$4::text),now())`,[randomUUID(),ch.account_id,actualDeviceId,input.privacyNoticeVersion]);
      await c.query(`INSERT INTO devicecontrol.device_consent_receipts(device_id,capability,consent_version,enabled,state_version,os_permission_state,user_action_at,received_at)
        VALUES($1,'device_health',$2,false,0,'unknown',$3,$3)
        ON CONFLICT(device_id,capability) DO UPDATE SET consent_version=EXCLUDED.consent_version,enabled=false,
          state_version=devicecontrol.device_consent_receipts.state_version+1,os_permission_state='unknown',
          user_action_at=EXCLUDED.user_action_at,received_at=EXCLUDED.received_at`, [actualDeviceId,input.consentVersion,input.now]);
      return { status:'approved', deviceId:actualDeviceId };
    });
  }
  async rotateRefreshTokenAtomically({refreshTokenHash,next,now,requestId=null}) {
    return this.transaction(async (c) => {
      const hint=await c.query(`SELECT c.device_id,c.family_id,d.account_id FROM devicecontrol.device_credentials c
        JOIN devicecontrol.devices d ON d.id=c.device_id WHERE c.refresh_token_hash=$1`,[refreshTokenHash]);
      const h=hint.rows[0];if(!h)return {status:'invalid'};
      const account=await c.query("SELECT id FROM devicecontrol.accounts WHERE id=$1 AND status='active' AND deletion_requested_at IS NULL FOR SHARE",[h.account_id]);
      if(!account.rowCount)return {status:'invalid'};
      const device=(await c.query('SELECT id,status,account_id,credential_generation FROM devicecontrol.devices WHERE id=$1 AND account_id=$2 FOR UPDATE',[h.device_id,h.account_id])).rows[0];
      if(!device)return {status:'invalid'};
      const family=(await c.query('SELECT id,status,generation FROM devicecontrol.device_credential_families WHERE id=$1 AND device_id=$2 FOR UPDATE',[h.family_id,h.device_id])).rows[0];
      if(!family)return {status:'invalid'};
      const credential=(await c.query('SELECT * FROM devicecontrol.device_credentials WHERE refresh_token_hash=$1 AND device_id=$2 AND family_id=$3 FOR UPDATE',[refreshTokenHash,h.device_id,h.family_id])).rows[0];
      if(!credential)return {status:'invalid'};
      const r={...credential,family_status:family.status,family_generation:family.generation,device_status:device.status,account_id:device.account_id,credential_generation:device.credential_generation};
      if (r.rotated_at) {
        await c.query("UPDATE devicecontrol.device_credential_families SET status='revoked',revoked_at=$2 WHERE id=$1",[r.family_id,now]);
        await c.query(`INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome,safe_metadata,created_at)
          VALUES($1,$2,'device',$3,'device.refresh.replay_detected','device',$3,'blocked',jsonb_build_object('request_id',$4::text),$5)`,[randomUUID(),r.account_id,r.device_id,requestId,now]);
        return {status:'replay'};
      }
      if (r.revoked_at || r.family_status!=='active' || r.device_status!=='active' || Number(r.generation)!==Number(r.family_generation) || Number(r.generation)!==Number(r.credential_generation) || new Date(r.refresh_expires_at)<=new Date(now)) return {status:'invalid'};
      await c.query('UPDATE devicecontrol.device_credentials SET rotated_at=$2 WHERE id=$1',[r.id,now]);
      await c.query(`INSERT INTO devicecontrol.device_credentials(id,family_id,device_id,generation,access_token_hash,refresh_token_hash,access_expires_at,refresh_expires_at,created_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[randomUUID(),r.family_id,r.device_id,r.generation,next.accessTokenHash,next.refreshTokenHash,next.accessExpiresAt,next.refreshExpiresAt,now]);
      await c.query(`INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome,safe_metadata,created_at)
        VALUES($1,$2,'device',$3,'device.credentials.refreshed','device',$3,'success',jsonb_build_object('request_id',$4::text),$5)`,[randomUUID(),r.account_id,r.device_id,requestId,now]);
      return {status:'rotated',deviceId:r.device_id};
    });
  }
  async revokeDeviceAndCredentialFamiliesAtomically({deviceId,revokedAt,actorType='system',actorId='system'}) {
    return this.transaction(async (c) => {
      const hint=(await c.query('SELECT account_id FROM devicecontrol.devices WHERE id=$1',[deviceId])).rows[0];
      if(!hint)return {status:'not_found'};
      const account=await c.query('SELECT id FROM devicecontrol.accounts WHERE id=$1 FOR SHARE',[hint.account_id]);
      if(!account.rowCount)return {status:'not_found'};
      const r=await c.query("UPDATE devicecontrol.devices SET status='revoked',revoked_at=$2,credential_generation=credential_generation+1 WHERE id=$1 AND status='active' RETURNING id,account_id",[deviceId,revokedAt]);
      await c.query("UPDATE devicecontrol.device_credential_families SET status='revoked',revoked_at=$2 WHERE device_id=$1 AND status='active'",[deviceId,revokedAt]);
      await c.query('UPDATE devicecontrol.device_credentials SET revoked_at=$2 WHERE device_id=$1 AND revoked_at IS NULL',[deviceId,revokedAt]);
      await c.query(`UPDATE devicecontrol.device_consent_receipts SET enabled=false,state_version=state_version+1,
        os_permission_state='unknown',user_action_at=$2,received_at=$2 WHERE device_id=$1 AND enabled=true`,[deviceId,revokedAt]);
      if(r.rowCount)await c.query(`INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome,created_at)
        VALUES($1,$2,$3,$4,'device.revoked','device',$5,'success',$6)`,[randomUUID(),r.rows[0].account_id,actorType,actorId,deviceId,revokedAt]);
      return {status:r.rowCount?'revoked':'not_found'};
    });
  }
  async findOwnedDevice({accountId,deviceId}) {
    const {rows}=await this.pool.query('SELECT * FROM devicecontrol.devices WHERE account_id=$1 AND id=$2 AND status<>\'deleted\'', [accountId,deviceId]); return mapDevice(rows[0]);
  }
  async findDeviceById(deviceId) {
    const {rows}=await this.pool.query('SELECT * FROM devicecontrol.devices WHERE id=$1',[deviceId]); return mapDevice(rows[0]);
  }
  async updateDeviceAssetCodeAtomically({accountId,deviceId,assetCode,userId}) {
    try {
      return await this.transaction(async(c)=>{
        const account=await c.query("SELECT id FROM devicecontrol.accounts WHERE id=$1 AND status='active' AND deletion_requested_at IS NULL FOR SHARE",[accountId]);
        if(!account.rowCount)return {status:'not_found'};
        const owner=await c.query("SELECT 1 FROM devicecontrol.account_members WHERE account_id=$1 AND user_id=$2 AND role='owner' FOR SHARE",[accountId,userId]);
        if(!owner.rowCount)return {status:'forbidden'};
        const device=await c.query("SELECT id FROM devicecontrol.devices WHERE id=$1 AND account_id=$2 AND status<>'deleted' FOR UPDATE",[deviceId,accountId]);
        if(!device.rowCount)return {status:'not_found'};
        const updated=await c.query('UPDATE devicecontrol.devices SET asset_code=$3 WHERE id=$1 AND account_id=$2 RETURNING asset_code',[deviceId,accountId,assetCode]);
        if(!updated.rowCount)return {status:'not_found'};
        await c.query(`INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome,safe_metadata)
          VALUES($1,$2,'user',$3,'device.asset_code.updated','device',$4,'success',jsonb_build_object('asset_code',$5::text))`,[randomUUID(),accountId,userId,deviceId,assetCode]);
        return {status:'updated',assetCode:updated.rows[0].asset_code};
      });
    } catch(error) {
      if(error?.code==='23505'&&error?.constraint==='devices_account_asset_code_uq')return {status:'conflict'};
      throw error;
    }
  }
  async getDeviceSyncSettings({accountId,deviceId}) {
    const {rows}=await this.pool.query("SELECT sync_interval_minutes,sync_requested_at FROM devicecontrol.devices WHERE id=$1 AND account_id=$2 AND status='active'",[deviceId,accountId]);
    const row=rows[0]; return row?{syncIntervalMinutes:Number(row.sync_interval_minutes),syncRequestedAt:row.sync_requested_at??null}:null;
  }
  async updateDeviceSyncIntervalAtomically({accountId,deviceId,intervalMinutes,userId}) {
    if(![15,30,60].includes(intervalMinutes))throw Object.assign(new Error('Invalid sync interval.'),{status:422,code:'invalid_sync_interval'});
    return this.transaction(async(c)=>{
      const account=await c.query("SELECT id FROM devicecontrol.accounts WHERE id=$1 AND status='active' AND deletion_requested_at IS NULL FOR SHARE",[accountId]);
      if(!account.rowCount)return {status:'not_found'};
      const owner=await c.query("SELECT 1 FROM devicecontrol.account_members WHERE account_id=$1 AND user_id=$2 AND role='owner' FOR SHARE",[accountId,userId]);
      if(!owner.rowCount)return {status:'forbidden'};
      const updated=await c.query("UPDATE devicecontrol.devices SET sync_interval_minutes=$3 WHERE id=$1 AND account_id=$2 AND status='active' RETURNING sync_interval_minutes,sync_requested_at",[deviceId,accountId,intervalMinutes]);
      if(!updated.rowCount)return {status:'not_found'};
      await c.query("INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome,safe_metadata) VALUES($1,$2,'user',$3,'device.sync_interval.updated','device',$4,'success',jsonb_build_object('interval_minutes',$5::integer))",[randomUUID(),accountId,userId,deviceId,intervalMinutes]);
      const row=updated.rows[0]; return {status:'updated',syncIntervalMinutes:Number(row.sync_interval_minutes),syncRequestedAt:row.sync_requested_at??null};
    });
  }
  async requestDeviceSyncNowAtomically({accountId,deviceId,userId,now=new Date().toISOString(),requiredOwnerGrantVersion='owner-grant-v1',requiredDeviceConsentVersion='device-consent-v1'}) {
    return this.transaction(async(c)=>{
      const account=await c.query("SELECT id,collection_paused_at FROM devicecontrol.accounts WHERE id=$1 AND status='active' AND deletion_requested_at IS NULL FOR SHARE",[accountId]);
      if(!account.rowCount)return {status:'not_found'};
      if(account.rows[0].collection_paused_at)return {status:'paused'};
      const owner=await c.query("SELECT 1 FROM devicecontrol.account_members WHERE account_id=$1 AND user_id=$2 AND role='owner' FOR SHARE",[accountId,userId]);
      if(!owner.rowCount)return {status:'forbidden'};
      const device=await c.query("SELECT id FROM devicecontrol.devices WHERE id=$1 AND account_id=$2 AND status='active' FOR UPDATE",[deviceId,accountId]);
      if(!device.rowCount)return {status:'not_found'};
      const capability=await c.query(`SELECT 1 FROM devicecontrol.devices d
        JOIN devicecontrol.capability_grants g ON g.device_id=d.id AND g.capability='device_health' AND g.enabled=true AND g.grant_version=$3
        JOIN devicecontrol.device_consent_receipts co ON co.device_id=d.id AND co.capability='device_health' AND co.enabled=true AND co.os_permission_state='not_required' AND co.consent_version=$4
        WHERE d.id=$1 AND d.account_id=$2 AND d.status='active'`,[deviceId,accountId,requiredOwnerGrantVersion,requiredDeviceConsentVersion]);
      if(!capability.rowCount)return {status:'capability_disabled'};
      const updated=await c.query("UPDATE devicecontrol.devices SET sync_requested_at=$3 WHERE id=$1 AND account_id=$2 AND status='active' RETURNING sync_interval_minutes,sync_requested_at",[deviceId,accountId,now]);
      if(!updated.rowCount)return {status:'not_found'};
      await c.query("INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome) VALUES($1,$2,'user',$3,'device.sync_now.requested','device',$4,'accepted')",[randomUUID(),accountId,userId,deviceId]);
      const row=updated.rows[0]; return {status:'requested',syncIntervalMinutes:Number(row.sync_interval_minutes),syncRequestedAt:row.sync_requested_at};
    });
  }
  async saveDevicePushToken({accountId,deviceId,sealedToken,now=new Date().toISOString(),requiredPrivacyNoticeVersion='privacy-notice-v3',requiredDeviceConsentVersion='device-consent-v1',requiredOwnerGrantVersion='owner-grant-v1'}) {
    return this.transaction(async(c)=>{
      const account=await c.query("SELECT id,collection_paused_at FROM devicecontrol.accounts WHERE id=$1 AND status='active' AND deletion_requested_at IS NULL FOR SHARE",[accountId]);
      if(!account.rowCount)return {status:'not_found'};
      if(account.rows[0].collection_paused_at)return {status:'paused'};
      const device=await c.query("SELECT id,privacy_notice_version,privacy_notice_accepted_at FROM devicecontrol.devices WHERE id=$1 AND account_id=$2 AND status='active' FOR UPDATE",[deviceId,accountId]);
      if(!device.rowCount)return {status:'not_found'};
      if(device.rows[0].privacy_notice_version!==requiredPrivacyNoticeVersion||device.rows[0].privacy_notice_accepted_at==null)return {status:'privacy_notice_required'};
      const capability=await c.query(`SELECT g.capability FROM devicecontrol.capability_grants g
        JOIN devicecontrol.device_consent_receipts co ON co.device_id=g.device_id AND co.capability=g.capability
        WHERE g.device_id=$1 AND g.enabled=true AND co.enabled=true AND g.grant_version=$2 AND
          co.consent_version=CASE WHEN g.capability='selected_notification_metadata' THEN 'notification-metadata-v2' ELSE $3 END AND
          ((g.capability='device_health' AND co.os_permission_state='not_required') OR
           (g.capability='selected_notification_metadata' AND co.os_permission_state='granted'))
        FOR UPDATE OF g,co`,[deviceId,requiredOwnerGrantVersion,requiredDeviceConsentVersion]);
      if(!capability.rowCount)return {status:'capability_disabled'};
      await c.query(`INSERT INTO devicecontrol.device_push_tokens(device_id,account_id,token_ciphertext,token_iv,token_auth_tag,updated_at)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT(device_id) DO UPDATE SET account_id=EXCLUDED.account_id,
        token_ciphertext=EXCLUDED.token_ciphertext,token_iv=EXCLUDED.token_iv,token_auth_tag=EXCLUDED.token_auth_tag,updated_at=EXCLUDED.updated_at`,
      [deviceId,accountId,sealedToken.ciphertext,sealedToken.iv,sealedToken.authTag,now]);
      return {status:'saved'};
    });
  }
  async findDevicePushToken({accountId,deviceId}) {
    const {rows}=await this.pool.query("SELECT token_ciphertext,token_iv,token_auth_tag FROM devicecontrol.device_push_tokens t JOIN devicecontrol.devices d ON d.id=t.device_id AND d.account_id=t.account_id WHERE t.device_id=$1 AND t.account_id=$2 AND d.status='active'",[deviceId,accountId]);
    const row=rows[0];return row?{ciphertext:row.token_ciphertext,iv:row.token_iv,authTag:row.token_auth_tag}:null;
  }
  async removeDevicePushToken({accountId,deviceId}) {
    const result=await this.pool.query('DELETE FROM devicecontrol.device_push_tokens WHERE device_id=$1 AND account_id=$2',[deviceId,accountId]);
    return {status:result.rowCount?'removed':'not_found'};
  }
  async getDevicePrivacyNotice({accountId,deviceId,requiredVersion='privacy-notice-v3'}) {
    const {rows}=await this.pool.query(`SELECT privacy_notice_version,privacy_notice_accepted_at
      FROM devicecontrol.devices WHERE id=$1 AND account_id=$2 AND status='active'`,[deviceId,accountId]);
    const row=rows[0];
    if(!row)return null;
    return {requiredVersion,acceptedVersion:row.privacy_notice_version??null,acceptedAt:row.privacy_notice_accepted_at??null,
      current:row.privacy_notice_version===requiredVersion&&row.privacy_notice_accepted_at!=null};
  }
  async recordDevicePrivacyNoticeReceiptAtomically({accountId,deviceId,version,acceptedAt,requiredVersion='privacy-notice-v3',receivedAt=new Date().toISOString()}) {
    if(typeof requiredVersion!=='string'||!requiredVersion.trim()||version!==requiredVersion||!isCanonicalIsoTimestamp(acceptedAt)||!isCanonicalIsoTimestamp(receivedAt))return {status:'invalid'};
    return this.transaction(async(c)=>{
      const account=await c.query("SELECT id FROM devicecontrol.accounts WHERE id=$1 AND status='active' AND deletion_requested_at IS NULL FOR SHARE",[accountId]);
      if(!account.rowCount)return {status:'not_found'};
      const device=await c.query(`SELECT privacy_notice_version,privacy_notice_accepted_at FROM devicecontrol.devices
        WHERE id=$1 AND account_id=$2 AND status='active' FOR UPDATE`,[deviceId,accountId]);
      if(!device.rowCount)return {status:'not_found'};
      const current=device.rows[0];
      if(current.privacy_notice_version===requiredVersion&&current.privacy_notice_accepted_at!=null)
        return {status:'accepted',version:current.privacy_notice_version,acceptedAt:current.privacy_notice_accepted_at,unchanged:true};
      const updated=await c.query(`UPDATE devicecontrol.devices SET privacy_notice_version=$3,privacy_notice_accepted_at=$4
        WHERE id=$1 AND account_id=$2 AND status='active'
        RETURNING privacy_notice_version,privacy_notice_accepted_at`,[deviceId,accountId,requiredVersion,receivedAt]);
      if(!updated.rowCount)return {status:'not_found'};
      await c.query(`INSERT INTO devicecontrol.security_audit_events
        (id,account_id,actor_type,actor_id,action,target_type,target_id,outcome,safe_metadata,created_at)
        VALUES($1,$2,'device',$3,'device.privacy_notice.accepted','device',$3,'success',jsonb_build_object('version',$4::text),now())`,
      [randomUUID(),accountId,deviceId,requiredVersion]);
      const row=updated.rows[0];
      return {status:'accepted',version:row.privacy_notice_version,acceptedAt:row.privacy_notice_accepted_at,unchanged:false};
    });
  }
  async updateDeviceHeartbeat({accountId,deviceId,health,receivedAt,requiredPrivacyNoticeVersion='privacy-notice-v3',requiredDeviceConsentVersion='device-consent-v1',requiredOwnerGrantVersion='owner-grant-v1'}) {
    return this.transaction(async(c)=>{
      const account=await c.query("SELECT collection_paused_at FROM devicecontrol.accounts WHERE id=$1 AND status='active' AND deleted_at IS NULL AND deletion_requested_at IS NULL FOR SHARE",[accountId]);
      if(!account.rowCount)return {status:'not_found'};
      if(account.rows[0].collection_paused_at)return {status:'paused'};
      const d=await c.query("SELECT last_heartbeat_sequence,manufacturer,model,android_version,android_sdk,app_version,privacy_notice_version,privacy_notice_accepted_at FROM devicecontrol.devices WHERE id=$1 AND account_id=$2 AND status='active' FOR UPDATE",[deviceId,accountId]);
      if(!d.rowCount)return {status:'not_found'};
      const acceptedAt=d.rows[0].privacy_notice_accepted_at instanceof Date?d.rows[0].privacy_notice_accepted_at.toISOString():d.rows[0].privacy_notice_accepted_at;
      if(!hasCurrentPrivacyNotice({version:d.rows[0].privacy_notice_version,acceptedAt,requiredVersion:requiredPrivacyNoticeVersion,now:new Date(receivedAt).toISOString()}))return {status:'privacy_notice_required'};
      const gate=await c.query("SELECT g.enabled grant_enabled,g.grant_version,c.enabled consent_enabled,c.consent_version,c.os_permission_state FROM devicecontrol.capability_grants g JOIN devicecontrol.device_consent_receipts c ON c.device_id=g.device_id AND c.capability=g.capability WHERE g.device_id=$1 AND g.capability='device_health' FOR UPDATE OF g,c",[deviceId]);
      if(!gate.rowCount||!gate.rows[0].grant_enabled||gate.rows[0].grant_version!==requiredOwnerGrantVersion||!gate.rows[0].consent_enabled||gate.rows[0].consent_version!==requiredDeviceConsentVersion||gate.rows[0].os_permission_state!=='not_required')return {status:'rejected'};
      const duplicate=await c.query('SELECT 1 FROM devicecontrol.device_snapshots WHERE device_id=$1 AND request_id=$2',[deviceId,health.requestId]);if(duplicate.rowCount)return {status:'duplicate'};
      if(health.sequence<=Number(d.rows[0].last_heartbeat_sequence))return {status:'stale'};
      const info=health.deviceInfo;
      const metadata=info?{manufacturer:info.manufacturer,model:info.model,androidVersion:info.androidVersion,androidSdk:info.androidSdk,appVersion:info.appVersion}:
        {manufacturer:d.rows[0].manufacturer,model:d.rows[0].model,androidVersion:d.rows[0].android_version,androidSdk:d.rows[0].android_sdk,appVersion:d.rows[0].app_version};
      if(info)await c.query('UPDATE devicecontrol.devices SET manufacturer=$2,model=$3,android_version=$4,android_sdk=$5,app_version=$6 WHERE id=$1',
        [deviceId,info.manufacturer,info.model,info.androidVersion,info.androidSdk,info.appVersion]);
      await c.query(`INSERT INTO devicecontrol.device_snapshots(id,device_id,request_id,sequence,observed_at,battery_percent,charging,network_transport,app_health,received_at,manufacturer,model,android_version,android_sdk,app_version)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15)`,[randomUUID(),deviceId,health.requestId,health.sequence,health.observedAt,health.batteryPercent??null,health.charging??null,null,null,receivedAt,metadata.manufacturer,metadata.model,metadata.androidVersion,metadata.androidSdk,metadata.appVersion]);
      await c.query('UPDATE devicecontrol.devices SET last_heartbeat_sequence=$2,last_seen_at=$3 WHERE id=$1',[deviceId,health.sequence,receivedAt]); return {status:'accepted'};
    });
  }
  async getDeviceCapabilities({accountId,deviceId,requiredOwnerGrantVersion='owner-grant-v1',requiredDeviceConsentVersion='device-consent-v1',requiredNotificationConsentVersion=NOTIFICATION_DISCLOSURE_VERSION,requiredPrivacyNoticeVersion='privacy-notice-v3'}) {
    const {rows}=await this.pool.query(`SELECT caps.capability,d.privacy_notice_version,d.privacy_notice_accepted_at,COALESCE(g.enabled,false) owner_grant_enabled,COALESCE(g.version,0) grant_version,g.grant_version disclosure_version,
      COALESCE(c.enabled,false) device_consent_enabled,c.consent_version,c.state_version,c.os_permission_state,c.user_action_at,c.received_at
      FROM devicecontrol.devices d CROSS JOIN (VALUES('device_health'),('installed_app_inventory'),('location'),('selected_notification_metadata'),('user_selected_files')) caps(capability)
      LEFT JOIN devicecontrol.capability_grants g ON g.device_id=d.id AND g.capability=caps.capability
      LEFT JOIN devicecontrol.device_consent_receipts c ON c.device_id=d.id AND c.capability=caps.capability
      WHERE d.id=$1 AND d.account_id=$2 ORDER BY caps.capability`,[deviceId,accountId]);
    return rows.map((r)=>{
      const ownerGrantEnabled=r.owner_grant_enabled===true;
      const ownerGrantVersionCurrent=r.disclosure_version===requiredOwnerGrantVersion;
      const deviceConsentEnabled=r.device_consent_enabled===true;
      const acceptedConsentVersion=r.capability==='selected_notification_metadata'?requiredNotificationConsentVersion:requiredDeviceConsentVersion;
      const consentVersionCurrent=r.consent_version===acceptedConsentVersion;
      const acceptedAt=r.privacy_notice_accepted_at instanceof Date?r.privacy_notice_accepted_at.toISOString():r.privacy_notice_accepted_at;
      const privacyNoticeCurrent=hasCurrentPrivacyNotice({version:r.privacy_notice_version,acceptedAt,requiredVersion:requiredPrivacyNoticeVersion,now:new Date().toISOString()});
      const permission=r.os_permission_state??'unknown';
      const permissionRequired=['location','selected_notification_metadata'].includes(r.capability);
      const state=!ownerGrantEnabled?'revoked':!deviceConsentEnabled?'disabled':!ownerGrantVersionCurrent||!consentVersionCurrent||!privacyNoticeCurrent?'expired':permissionRequired&&permission==='denied'?'permission_denied':permissionRequired&&permission!=='granted'?'pending_permission':!permissionRequired&&permission!=='not_required'?'pending_permission':'enabled';
      return {capability:r.capability,enabled:ownerGrantEnabled&&ownerGrantVersionCurrent&&deviceConsentEnabled&&consentVersionCurrent&&privacyNoticeCurrent&&state==='enabled',deviceConsentEnabled,ownerGrantEnabled,grantVersion:Number(r.grant_version??0),grantDisclosureVersion:r.disclosure_version??null,consentVersion:r.consent_version??null,acceptedConsentVersion,consentCurrent:deviceConsentEnabled&&consentVersionCurrent,privacyNoticeCurrent,osPermissionState:permission,state,version:Number(r.state_version??0),updatedAt:r.received_at??null,userActionAt:r.user_action_at??null};
    });
  }
  async getOwnerDeviceCapabilities({accountId,deviceId,requiredOwnerGrantVersion='owner-grant-v1',requiredDeviceConsentVersion='device-consent-v1',requiredNotificationConsentVersion='notification-metadata-v2',requiredPrivacyNoticeVersion='privacy-notice-v3'}) {
    const {rows}=await this.pool.query(`SELECT caps.capability,COALESCE(g.enabled,false) enabled,COALESCE(g.version,0) version,g.grant_version,c.consent_version,
      COALESCE(c.enabled,false) consent_enabled,c.state_version,c.os_permission_state,d.privacy_notice_version,d.privacy_notice_accepted_at
      FROM devicecontrol.devices d CROSS JOIN (VALUES('device_health'),('installed_app_inventory'),('location'),('selected_notification_metadata'),('user_selected_files')) caps(capability)
      LEFT JOIN devicecontrol.capability_grants g ON g.device_id=d.id AND g.capability=caps.capability
      LEFT JOIN devicecontrol.device_consent_receipts c ON c.device_id=d.id AND c.capability=caps.capability
      WHERE d.id=$1 AND d.account_id=$2 ORDER BY caps.capability`,[deviceId,accountId]);
    return rows.map((r)=>{
      const acceptedConsentVersion=r.capability==='selected_notification_metadata'?requiredNotificationConsentVersion:requiredDeviceConsentVersion;
      const grantCurrent=r.grant_version===requiredOwnerGrantVersion;
      const consentCurrent=r.consent_version===acceptedConsentVersion;
      const acceptedAt=r.privacy_notice_accepted_at instanceof Date?r.privacy_notice_accepted_at.toISOString():r.privacy_notice_accepted_at;
      const privacyNoticeCurrent=hasCurrentPrivacyNotice({version:r.privacy_notice_version,acceptedAt,requiredVersion:requiredPrivacyNoticeVersion,now:new Date().toISOString()});
      const osPermissionState=r.os_permission_state??'unknown';
      const state=r.enabled!==true?'revoked':!grantCurrent?'expired':r.consent_enabled!==true?'disabled':!consentCurrent||!privacyNoticeCurrent?'expired':r.capability==='selected_notification_metadata'&&osPermissionState==='denied'?'permission_denied':r.capability==='selected_notification_metadata'&&osPermissionState!=='granted'?'pending_permission':'enabled';
      return {capability:r.capability,enabled:r.enabled===true&&grantCurrent,version:Number(r.version??0),grantVersion:r.grant_version??null,consentVersion:r.consent_version??null,acceptedConsentVersion,consentEnabled:r.consent_enabled===true,consentCurrent,privacyNoticeCurrent,state,stateVersion:Number(r.state_version??0),osPermissionState};
    });
  }
  async getCapabilityGrant({accountId,deviceId,capability}) {
    const {rows}=await this.pool.query(`SELECT g.enabled,g.version,g.grant_version,c.consent_version,c.enabled consent_enabled,c.state_version,c.os_permission_state
      FROM devicecontrol.devices d LEFT JOIN devicecontrol.capability_grants g ON g.device_id=d.id AND g.capability=$3
      LEFT JOIN devicecontrol.device_consent_receipts c ON c.device_id=d.id AND c.capability=$3
      WHERE d.id=$1 AND d.account_id=$2`,[deviceId,accountId,capability]);const r=rows[0];return r&&{enabled:r.enabled??false,version:r.version??0,grantVersion:r.grant_version,consentVersion:r.consent_version,consentEnabled:r.consent_enabled??false,stateVersion:r.state_version??0,osPermissionState:r.os_permission_state??'unknown'};
  }
  async updateDeviceConsent({accountId,deviceId,capability,update,receivedAt,requiredPrivacyNoticeVersion='privacy-notice-v3'}) {
    return this.transaction(async(c)=>{
      const account=await c.query("SELECT collection_paused_at FROM devicecontrol.accounts WHERE id=$1 AND status='active' AND deletion_requested_at IS NULL FOR SHARE",[accountId]);
      if(!account.rowCount)return {status:'not_found'};
      if(update.enabled&&account.rows[0].collection_paused_at)return {status:'paused'};
      const d=await c.query("SELECT id,privacy_notice_version,privacy_notice_accepted_at FROM devicecontrol.devices WHERE id=$1 AND account_id=$2 AND status='active' FOR UPDATE",[deviceId,accountId]); if(!d.rowCount)return {status:'not_found'};
      if(update.enabled&&(d.rows[0].privacy_notice_version!==requiredPrivacyNoticeVersion||d.rows[0].privacy_notice_accepted_at==null))return {status:'privacy_notice_required'};
      const prior=await c.query('SELECT state_version FROM devicecontrol.device_consent_receipts WHERE device_id=$1 AND capability=$2 FOR UPDATE',[deviceId,capability]);
      const version=prior.rows[0]?.state_version??0; if(update.enabled && update.expectedVersion!==version)return {status:'stale'};
      const grant=await c.query('SELECT enabled FROM devicecontrol.capability_grants WHERE device_id=$1 AND capability=$2',[deviceId,capability]);
      if(update.enabled && !grant.rows[0]?.enabled)return {status:'grant_missing'};
      await c.query(`INSERT INTO devicecontrol.device_consent_receipts(device_id,capability,consent_version,enabled,state_version,os_permission_state,user_action_at,received_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) ON CONFLICT(device_id,capability) DO UPDATE SET consent_version=EXCLUDED.consent_version,enabled=EXCLUDED.enabled,state_version=EXCLUDED.state_version,os_permission_state=EXCLUDED.os_permission_state,user_action_at=EXCLUDED.user_action_at,received_at=EXCLUDED.received_at`,[deviceId,capability,update.consentVersion,update.enabled,version+1,update.osPermissionState,update.userActionAt,receivedAt]);
      await c.query(`INSERT INTO devicecontrol.security_audit_events
        (id,account_id,actor_type,actor_id,action,target_type,target_id,outcome,safe_metadata,created_at)
        VALUES($1,$2,'device',$3,'device.capability_consent.updated','device',$4,'success',
          jsonb_build_object('capability',$5::text,'enabled',$6::boolean,'consent_version',$7::text,'state_version',$8::integer,'os_permission_state',$9::text),$10)`,
      [randomUUID(),accountId,deviceId,deviceId,capability,update.enabled,update.consentVersion,version+1,update.osPermissionState,receivedAt]);
      const activeCapability=await c.query(`SELECT 1 FROM devicecontrol.capability_grants g
        JOIN devicecontrol.device_consent_receipts co ON co.device_id=g.device_id AND co.capability=g.capability
        WHERE g.device_id=$1 AND g.enabled=true AND co.enabled=true AND
          ((g.capability='device_health' AND co.os_permission_state='not_required') OR
           (g.capability='selected_notification_metadata' AND co.os_permission_state='granted')) LIMIT 1`,[deviceId]);
      if(!activeCapability.rowCount)await c.query('DELETE FROM devicecontrol.device_push_tokens WHERE device_id=$1',[deviceId]);
      return {status:'updated',version:version+1};
    });
  }
  async updateOwnerCapabilityGrant({accountId,deviceId,capability,update,userId}) {
    return this.transaction(async(c)=>{
      const account=await c.query("SELECT id FROM devicecontrol.accounts WHERE id=$1 AND status='active' AND deletion_requested_at IS NULL FOR SHARE",[accountId]);if(!account.rowCount)return {status:'unavailable'};
      const d=await c.query("SELECT id,status FROM devicecontrol.devices WHERE id=$1 AND account_id=$2 AND status='active' FOR UPDATE",[deviceId,accountId]); if(!d.rowCount)return {status:'not_found'};
      const owner=await c.query("SELECT 1 FROM devicecontrol.account_members WHERE account_id=$1 AND user_id=$2 AND role='owner'",[accountId,userId]); if(!owner.rowCount)return {status:'forbidden'};
      const prior=await c.query('SELECT version FROM devicecontrol.capability_grants WHERE device_id=$1 AND capability=$2 FOR UPDATE',[deviceId,capability]); const version=prior.rows[0]?.version??0;
      if(update.enabled && update.expectedVersion!==version)return {status:'stale'};
      await c.query(`INSERT INTO devicecontrol.capability_grants(id,device_id,capability,enabled,version,grant_version,granted_by_user_id,updated_at,revoked_at)
        VALUES($1,$2,$3,$4,1,$5,$6,now(),CASE WHEN $4 THEN NULL ELSE now() END)
        ON CONFLICT(device_id,capability) DO UPDATE SET enabled=EXCLUDED.enabled,version=devicecontrol.capability_grants.version+1,grant_version=EXCLUDED.grant_version,granted_by_user_id=EXCLUDED.granted_by_user_id,updated_at=now(),revoked_at=CASE WHEN EXCLUDED.enabled THEN NULL ELSE now() END`,[randomUUID(),deviceId,capability,update.enabled,update.grantVersion,userId]);
      if(!update.enabled)await c.query('UPDATE devicecontrol.device_consent_receipts SET enabled=false,state_version=state_version+1,received_at=now() WHERE device_id=$1 AND capability=$2 AND enabled=true',[deviceId,capability]);
      const activeCapability=await c.query(`SELECT 1 FROM devicecontrol.capability_grants g
        JOIN devicecontrol.device_consent_receipts co ON co.device_id=g.device_id AND co.capability=g.capability
        WHERE g.device_id=$1 AND g.enabled=true AND co.enabled=true AND
          ((g.capability='device_health' AND co.os_permission_state='not_required') OR
           (g.capability='selected_notification_metadata' AND co.os_permission_state='granted')) LIMIT 1`,[deviceId]);
      if(!activeCapability.rowCount)await c.query('DELETE FROM devicecontrol.device_push_tokens WHERE device_id=$1',[deviceId]);
      await c.query(`INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome)
        VALUES($1,$2,'user',$3,$4,'device',$5,'success')`,[randomUUID(),accountId,userId,`capability.${capability}.${update.enabled?'granted':'revoked'}`,deviceId]);
      return {status:'updated',version:version+1};
    });
  }
  async createDataRequest({accountId,userId,type}) {
    const id=randomUUID(); await this.transaction(async(c)=>{await c.query('INSERT INTO devicecontrol.data_requests(id,account_id,request_type,requested_by_user_id) VALUES($1,$2,$3,$4)',[id,accountId,type,userId]);await c.query(`INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome) VALUES($1,$2,'user',$3,$4,'data_request',$5,'accepted')`,[randomUUID(),accountId,userId,`data_request.${type}`,id]);});return {id,status:'pending'};
  }
  async readInstalledApps({accountId,deviceId}) {
    const {rows}=await this.pool.query(`SELECT s.id snapshot_id,s.sequence,s.captured_at,s.received_at,r.package_name,r.label,r.version_name,r.version_code,r.system_app
      FROM devicecontrol.devices d LEFT JOIN LATERAL (SELECT * FROM devicecontrol.installed_app_snapshots WHERE device_id=d.id ORDER BY received_at DESC,sequence DESC,id DESC LIMIT 1) s ON true
      LEFT JOIN devicecontrol.installed_app_records r ON r.snapshot_id=s.id WHERE d.id=$1 AND d.account_id=$2 ORDER BY r.package_name`,[deviceId,accountId]);
    if(!rows.length||!rows[0].snapshot_id)return null; const x=rows[0]; return {snapshotId:x.snapshot_id,sequence:x.sequence,capturedAt:x.captured_at,receivedAt:x.received_at,packages:rows.filter(r=>r.package_name).map(r=>({packageName:r.package_name,label:r.label,versionName:r.version_name,versionCode:r.version_code,systemApp:r.system_app}))};
  }
  async listOwnedDevices({accountId,limit=25,cursor=null,requiredOwnerGrantVersion='owner-grant-v1',requiredDeviceConsentVersion='device-consent-v1',requiredPrivacyNoticeVersion='privacy-notice-v3'}) {
    const pageLimit=Math.min(100,Math.max(1,limit));
    const after=decodePageCursor(cursor);
    const {rows}=await this.pool.query(`SELECT d.*,s.battery_percent,s.charging,s.observed_at AS battery_observed_at,${cursorTimestampSql('d.created_at')}
      FROM devicecontrol.devices d LEFT JOIN LATERAL (
        SELECT battery_percent,charging,observed_at FROM devicecontrol.device_snapshots
        WHERE device_id=d.id AND received_at>=now()-interval '30 days'
          AND ${deviceHealthAuthorizationSql('d','$2','$3','$4')}
        ORDER BY sequence DESC LIMIT 1
      ) s ON true
      WHERE d.account_id=$1 AND d.status<>'deleted'
      AND ($5::timestamptz IS NULL OR (created_at,id)<($5::timestamptz,$6::uuid))
      ORDER BY created_at DESC,id DESC LIMIT $7`,[accountId,requiredOwnerGrantVersion,requiredDeviceConsentVersion,requiredPrivacyNoticeVersion,after?.at??null,after?.id??null,pageLimit]);
    return {items:rows.map(mapDevice),nextCursor:rows.length===pageLimit?encodePageCursor(rows.at(-1),'cursor_at'):null};
  }
  async listBatteryHistory({accountId,deviceId,limit=24,requiredOwnerGrantVersion='owner-grant-v1',requiredDeviceConsentVersion='device-consent-v1',requiredPrivacyNoticeVersion='privacy-notice-v3'}) {
    const pageLimit=Math.min(3000,Math.max(1,Number.isSafeInteger(limit)?limit:24));
    const {rows}=await this.pool.query(`SELECT s.sequence,s.observed_at,s.received_at,s.battery_percent,s.charging,
      s.manufacturer,s.model,s.android_version,s.android_sdk,s.app_version
      FROM devicecontrol.device_snapshots s JOIN devicecontrol.devices d ON d.id=s.device_id
      WHERE d.id=$1 AND d.account_id=$2 AND s.received_at>=now()-interval '30 days'
        AND ${deviceHealthAuthorizationSql('d','$3','$4','$5')}
      ORDER BY s.received_at DESC,s.sequence DESC LIMIT $6`,[deviceId,accountId,requiredOwnerGrantVersion,requiredDeviceConsentVersion,requiredPrivacyNoticeVersion,pageLimit]);
    return {items:rows.map((row)=>({sequence:Number(row.sequence),observedAt:row.observed_at,receivedAt:row.received_at,
      batteryPercent:row.battery_percent==null?null:Number(row.battery_percent),charging:row.charging,
      manufacturer:row.manufacturer??null,model:row.model??null,androidVersion:row.android_version??null,
      androidSdk:row.android_sdk==null?null:Number(row.android_sdk),appVersion:row.app_version??null}))};
  }
  async getCapabilityGate({accountId,deviceId,capability}) {
    const {rows}=await this.pool.query(`SELECT d.status device_status,(a.collection_paused_at IS NOT NULL OR a.deletion_requested_at IS NOT NULL OR a.status<>'active') account_paused,
      g.id capability_grant_id,g.enabled owner_grant_enabled,g.version grant_version,g.grant_version grant_disclosure_version,
      c.enabled device_consent_enabled,c.consent_version,c.os_permission_state reported_os_permission_state
      FROM devicecontrol.devices d JOIN devicecontrol.accounts a ON a.id=d.account_id
      LEFT JOIN devicecontrol.capability_grants g ON g.device_id=d.id AND g.capability=$3
      LEFT JOIN devicecontrol.device_consent_receipts c ON c.device_id=d.id AND c.capability=$3
      WHERE d.id=$2 AND d.account_id=$1`,[accountId,deviceId,capability]);
    const r=rows[0]; return r&&{deviceStatus:r.device_status,accountPaused:r.account_paused===true,capabilityGrantId:r.capability_grant_id,ownerGrantEnabled:r.owner_grant_enabled===true,grantVersion:r.grant_version,grantDisclosureVersion:r.grant_disclosure_version,deviceConsentEnabled:r.device_consent_enabled===true,consentVersion:r.consent_version,reportedOsPermissionState:r.reported_os_permission_state};
  }
  async getInstalledAppsGate(args) { return this.getCapabilityGate(args); }
  async getNotificationGate(args) {
    const gate=await this.getCapabilityGate(args); if(!gate)return null;
    const {rows}=await this.pool.query('SELECT packages,version FROM devicecontrol.notification_app_allowlists WHERE device_id=$1',[args.deviceId]);
    return {...gate,allowedPackages:rows[0]?.packages??[],allowlistVersion:rows[0]?.version??0};
  }
  async acceptEventAtomically({deviceId,accountId=null,eventId,sequence,eventType,capability,occurredAt,receivedAt,metadata}) {
    return this.transaction(async(c)=>{
      if(!accountId){accountId=(await c.query('SELECT account_id FROM devicecontrol.devices WHERE id=$1',[deviceId])).rows[0]?.account_id;if(!accountId)return {status:'stale_sequence'};}
      const account=await c.query("SELECT collection_paused_at FROM devicecontrol.accounts WHERE id=$1 AND status='active' AND deletion_requested_at IS NULL FOR SHARE",[accountId]);
      if(!account.rowCount)return {status:'stale_sequence'};
      if(account.rows[0].collection_paused_at)return {status:'paused'};
      const {rows}=await c.query("SELECT last_event_sequence FROM devicecontrol.devices WHERE id=$1 AND account_id=$2 AND status='active' FOR UPDATE",[deviceId,accountId]); if(!rows[0])return {status:'stale_sequence'};
      if(capability){
        const gate=await c.query('SELECT g.enabled grant_enabled,c.enabled consent_enabled,c.os_permission_state FROM devicecontrol.capability_grants g JOIN devicecontrol.device_consent_receipts c ON c.device_id=g.device_id AND c.capability=g.capability WHERE g.device_id=$1 AND g.capability=$2 FOR UPDATE OF g,c',[deviceId,capability]);
        const permissionRequired=['location','selected_notification_metadata'].includes(capability);
        if(!gate.rowCount||!gate.rows[0].grant_enabled||!gate.rows[0].consent_enabled||
          permissionRequired&&gate.rows[0].os_permission_state!=='granted'||
          !permissionRequired&&gate.rows[0].os_permission_state!=='not_required')return {status:'rejected'};
      }
      const exists=await c.query('SELECT 1 FROM devicecontrol.device_events WHERE device_id=$1 AND event_id=$2',[deviceId,eventId]); if(exists.rowCount)return {status:'duplicate'};
      if(sequence<=Number(rows[0].last_event_sequence))return {status:'stale_sequence'};
      await c.query('INSERT INTO devicecontrol.device_events(id,device_id,event_id,sequence,event_type,capability,occurred_at,received_at,safe_metadata) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[randomUUID(),deviceId,eventId,sequence,eventType,capability??null,occurredAt,receivedAt,JSON.stringify(metadata??{})]);
      await c.query('UPDATE devicecontrol.devices SET last_event_sequence=$2,last_seen_at=$3 WHERE id=$1',[deviceId,sequence,receivedAt]); return {status:'accepted'};
    });
  }
  async saveInstalledAppSnapshotAtomically({accountId,deviceId,snapshot,expectedGrantVersion,expectedConsentVersion,receivedAt}) {
    return this.transaction(async(c)=>{
      const account=await c.query("SELECT collection_paused_at FROM devicecontrol.accounts WHERE id=$1 AND status='active' AND deletion_requested_at IS NULL FOR SHARE",[accountId]);
      if(!account.rowCount)return {status:'rejected'};
      if(account.rows[0].collection_paused_at)return {status:'paused'};
      const gate=await c.query(`SELECT d.last_installed_apps_sequence,g.enabled,g.version,c.enabled consent_enabled,c.consent_version
        FROM devicecontrol.devices d JOIN devicecontrol.capability_grants g ON g.device_id=d.id AND g.capability='installed_app_inventory'
        JOIN devicecontrol.device_consent_receipts c ON c.device_id=d.id AND c.capability='installed_app_inventory'
        WHERE d.id=$1 AND d.account_id=$2 AND d.status='active' FOR UPDATE OF d,g,c`,[deviceId,accountId]);
      const r=gate.rows[0]; if(!r||!r.enabled||!r.consent_enabled||r.version!==expectedGrantVersion||r.consent_version!==expectedConsentVersion)return {status:'rejected'};
      if(snapshot.sequence<=Number(r.last_installed_apps_sequence))return {status:'stale_sequence'};
      await c.query('INSERT INTO devicecontrol.installed_app_snapshots(id,device_id,sequence,captured_at,received_at) VALUES($1,$2,$3,$4,$5)',[snapshot.snapshotId,deviceId,snapshot.sequence,snapshot.capturedAt,receivedAt]);
      for(const p of snapshot.packages) await c.query('INSERT INTO devicecontrol.installed_app_records(snapshot_id,package_name,label,version_name,version_code,system_app) VALUES($1,$2,$3,$4,$5,$6)',[snapshot.snapshotId,p.packageName,p.label,p.versionName,p.versionCode,p.systemApp]);
      await c.query('UPDATE devicecontrol.devices SET last_installed_apps_sequence=$2,last_seen_at=$3 WHERE id=$1',[deviceId,snapshot.sequence,receivedAt]); return {status:'accepted'};
    });
  }
  async ingestNotificationMetadataAtomically({accountId,deviceId,events,expectedGrantVersion,expectedGrantDisclosureVersion='owner-grant-v1',expectedConsentVersion,expectedAcceptedConsentVersion='notification-metadata-v2',expectedAllowlistVersion,receivedAt,requiredPrivacyNoticeVersion='privacy-notice-v3'}) {
    return this.transaction(async(c)=>{
      const account=await c.query("SELECT collection_paused_at FROM devicecontrol.accounts WHERE id=$1 AND status='active' AND deletion_requested_at IS NULL FOR SHARE",[accountId]);
      if(!account.rowCount)return {status:'rejected'};
      if(account.rows[0].collection_paused_at)return {status:'paused'};
      const {rows}=await c.query(`SELECT d.status device_status,d.last_notification_sequence,d.privacy_notice_version,d.privacy_notice_accepted_at,g.enabled grant_enabled,g.version grant_version,g.grant_version grant_disclosure_version,
        co.enabled consent_enabled,co.consent_version,co.os_permission_state,n.packages,n.version allowlist_version
        FROM devicecontrol.devices d JOIN devicecontrol.capability_grants g ON g.device_id=d.id AND g.capability='selected_notification_metadata'
        JOIN devicecontrol.device_consent_receipts co ON co.device_id=d.id AND co.capability='selected_notification_metadata'
        JOIN devicecontrol.notification_app_allowlists n ON n.device_id=d.id
        WHERE d.id=$1 AND d.account_id=$2 FOR UPDATE OF d,g,co,n`,[deviceId,accountId]);
      const r=rows[0]; if(!r||r.device_status!=='active'||!r.grant_enabled||!r.consent_enabled||r.os_permission_state!=='granted'||r.grant_version!==expectedGrantVersion||r.grant_disclosure_version!==expectedGrantDisclosureVersion||r.consent_version!==expectedConsentVersion||r.consent_version!==expectedAcceptedConsentVersion||r.allowlist_version!==expectedAllowlistVersion)return {status:'rejected'};
      const acceptedAt=r.privacy_notice_accepted_at instanceof Date?r.privacy_notice_accepted_at.toISOString():r.privacy_notice_accepted_at;
      if(!hasCurrentPrivacyNotice({version:r.privacy_notice_version,acceptedAt,requiredVersion:requiredPrivacyNoticeVersion,now:new Date().toISOString()}))return {status:'privacy_notice_required'};
      const allowed=new Set(r.packages);let sequence=Number(r.last_notification_sequence),accepted=0,duplicates=0;const pending=[];
      for(const event of events){
        const duplicate=await c.query('SELECT 1 FROM devicecontrol.notification_metadata_events WHERE device_id=$1 AND event_id=$2',[deviceId,event.eventId]);
        if(duplicate.rowCount){duplicates++;continue;}
        if(event.sequence<=sequence||!allowed.has(event.packageName))return {status:'stale_sequence'};
        sequence=event.sequence;pending.push(event);
      }
      for(const event of pending)await c.query(`INSERT INTO devicecontrol.notification_metadata_events
        (id,device_id,event_id,sequence,package_name,app_label,category,posted_at,received_at,notification_key_hash,status,removed_at)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::timestamptz,$10,$11::text,CASE WHEN $11::text='removed' THEN $9::timestamptz ELSE NULL::timestamptz END)
        ON CONFLICT(device_id,notification_key_hash) WHERE notification_key_hash IS NOT NULL
        DO UPDATE SET event_id=EXCLUDED.event_id,sequence=EXCLUDED.sequence,package_name=EXCLUDED.package_name,
          app_label=EXCLUDED.app_label,category=EXCLUDED.category,posted_at=EXCLUDED.posted_at,
          received_at=EXCLUDED.received_at,status=EXCLUDED.status,removed_at=EXCLUDED.removed_at`,
        [randomUUID(),deviceId,event.eventId,event.sequence,event.packageName,event.appLabel,event.category,event.postedAt,receivedAt,event.notificationKeyHash,event.status]);
      accepted=pending.length;
      await c.query('UPDATE devicecontrol.devices SET last_notification_sequence=$2,last_seen_at=$3 WHERE id=$1',[deviceId,sequence,receivedAt]);return {status:'accepted',accepted,duplicates};
    });
  }
  async listDeviceEvents({accountId,deviceId,limit=25,cursor=null}) {
    const pageLimit=Math.min(100,Math.max(1,limit)); const after=decodePageCursor(cursor);
    const {rows}=await this.pool.query(`SELECT e.*,${cursorTimestampSql('e.received_at')} FROM devicecontrol.device_events e JOIN devicecontrol.devices d ON d.id=e.device_id
      WHERE d.id=$1 AND d.account_id=$2 AND e.received_at>=now()-interval '90 days'
      AND ($3::timestamptz IS NULL OR (e.received_at,e.id)<($3::timestamptz,$4::uuid))
      ORDER BY e.received_at DESC,e.id DESC LIMIT $5`,[deviceId,accountId,after?.at??null,after?.id??null,pageLimit]);
    return {items:rows.map(r=>({eventId:r.event_id,sequence:r.sequence,eventType:r.event_type,capability:r.capability,occurredAt:r.occurred_at,receivedAt:r.received_at,metadata:r.safe_metadata})),nextCursor:rows.length===pageLimit?encodePageCursor(rows.at(-1),'cursor_at'):null};
  }
  async listSecurityAuditEvents({accountId,deviceId=null,from=null,to=null,action=null,limit=25,cursor=null}) {
    const pageLimit=Math.min(100,Math.max(1,limit)); const after=decodePageCursor(cursor);
    const values=[accountId,after?.at??null,after?.id??null,pageLimit];
    const filters=["account_id=$1","created_at>=now()-interval '90 days'","($2::timestamptz IS NULL OR (created_at,id)<($2::timestamptz,$3::uuid))"];
    if(deviceId){values.push(deviceId);filters.push(`(target_id=$${values.length} OR actor_id=$${values.length})`);}
    if(from){values.push(from);filters.push(`created_at >= $${values.length}::timestamptz`);}
    if(to){values.push(to);filters.push(`created_at < $${values.length}::timestamptz`);}
    if(action){values.push(action);filters.push(`action=$${values.length}`);}
    const {rows}=await this.pool.query(`SELECT id,actor_type,actor_id,action,target_type,target_id,outcome,safe_metadata,created_at,${cursorTimestampSql('created_at')}
      FROM devicecontrol.security_audit_events WHERE ${filters.join(' AND ')}
      ORDER BY created_at DESC,id DESC LIMIT $4`,values);
    return {items:rows.map(r=>({id:r.id,actorType:r.actor_type,actorId:r.actor_id,action:r.action,targetType:r.target_type,targetId:r.target_id,outcome:r.outcome,metadata:r.safe_metadata,createdAt:r.created_at})),nextCursor:rows.length===pageLimit?encodePageCursor(rows.at(-1),'cursor_at'):null};
  }
  async listNotificationMetadata({accountId,deviceId,limit=25,cursor=null,packageName=null,from=null,to=null,search=null,
    requiredOwnerGrantVersion='owner-grant-v1',requiredConsentVersion=NOTIFICATION_DISCLOSURE_VERSION,requiredPrivacyNoticeVersion='privacy-notice-v3',
    requiredAllowlistVersion=NOTIFICATION_DISCLOSURE_VERSION,approvedPackages=[]}) {
    const pageLimit=Math.min(100,Math.max(1,limit)); const after=decodePageCursor(cursor);
    return this.transaction(async(client)=>{
      // Acquire locks in the same account -> device -> grant -> consent -> allowlist order
      // used by the corresponding mutation paths, so a revocation cannot race this read.
      const account=await client.query("SELECT id FROM devicecontrol.accounts WHERE id=$1 AND status='active' AND deleted_at IS NULL AND deletion_requested_at IS NULL AND collection_paused_at IS NULL FOR SHARE",[accountId]);
      if(!account.rowCount)return {authorized:false,items:[],nextCursor:null};
      const device=await client.query("SELECT id,privacy_notice_version,privacy_notice_accepted_at FROM devicecontrol.devices WHERE id=$1 AND account_id=$2 AND status='active' FOR SHARE",[deviceId,accountId]);
      if(!device.rowCount)return {authorized:false,items:[],nextCursor:null};
      const acceptedAt=device.rows[0].privacy_notice_accepted_at instanceof Date?device.rows[0].privacy_notice_accepted_at.toISOString():device.rows[0].privacy_notice_accepted_at;
      if(!hasCurrentPrivacyNotice({version:device.rows[0].privacy_notice_version,acceptedAt,requiredVersion:requiredPrivacyNoticeVersion,now:new Date().toISOString()}))return {authorized:false,items:[],nextCursor:null};
      const grant=await client.query("SELECT enabled FROM devicecontrol.capability_grants WHERE device_id=$1 AND capability='selected_notification_metadata' AND enabled=true AND grant_version=$2 FOR SHARE",[deviceId,requiredOwnerGrantVersion]);
      if(!grant.rowCount)return {authorized:false,items:[],nextCursor:null};
      const consent=await client.query("SELECT enabled FROM devicecontrol.device_consent_receipts WHERE device_id=$1 AND capability='selected_notification_metadata' AND enabled=true AND consent_version=$2 AND os_permission_state='granted' FOR SHARE",[deviceId,requiredConsentVersion]);
      if(!consent.rowCount)return {authorized:false,items:[],nextCursor:null};
      const allowlist=await client.query('SELECT packages FROM devicecontrol.notification_app_allowlists WHERE device_id=$1 AND grant_version=$2 FOR SHARE',[deviceId,requiredAllowlistVersion]);
      const activePackages=Array.isArray(allowlist.rows[0]?.packages)
        ?allowlist.rows[0].packages.filter((name)=>approvedPackages.includes(name)):[];
      if(!activePackages.length)return {authorized:false,items:[],nextCursor:null};
      const values=[deviceId,accountId,after?.at??null,after?.id??null,pageLimit,activePackages];
      const filters=["d.id=$1","d.account_id=$2","e.received_at>=now()-interval '30 days'","($3::timestamptz IS NULL OR (e.received_at,e.id)<($3::timestamptz,$4::uuid))","e.package_name=ANY($6::text[])"];
      if(packageName){values.push(packageName);filters.push(`e.package_name=$${values.length}`);}
      if(from){values.push(from);filters.push(`e.received_at >= $${values.length}::timestamptz`);}
      if(to){values.push(to);filters.push(`e.received_at < $${values.length}::timestamptz`);}
      if(search){values.push(`%${search}%`);filters.push(`(e.package_name ILIKE $${values.length} OR e.app_label ILIKE $${values.length} OR e.category ILIKE $${values.length})`);}
      const {rows}=await client.query(`SELECT e.*,${cursorTimestampSql('e.received_at')} FROM devicecontrol.notification_metadata_events e JOIN devicecontrol.devices d ON d.id=e.device_id
        WHERE ${filters.join(' AND ')} ORDER BY e.received_at DESC,e.id DESC LIMIT $5`,values);
      return {authorized:true,items:rows.map(r=>({eventId:r.event_id,sequence:Number(r.sequence),packageName:r.package_name,appLabel:r.app_label,category:r.category,postedAt:r.posted_at,receivedAt:r.received_at,status:r.status,removedAt:r.removed_at})),nextCursor:rows.length===pageLimit?encodePageCursor(rows.at(-1),'cursor_at'):null};
    });
  }
  async ingestLocationSampleAtomically({accountId,deviceId,sample,expectedGrantVersion,expectedConsentVersion,receivedAt,id}) {
    return this.transaction(async(c)=>{
      const account=await c.query("SELECT collection_paused_at FROM devicecontrol.accounts WHERE id=$1 AND status='active' AND deletion_requested_at IS NULL FOR SHARE",[accountId]);
      if(!account.rowCount)return {status:'rejected'};
      if(account.rows[0].collection_paused_at)return {status:'paused'};
      const {rows}=await c.query(`SELECT d.status,d.last_location_sequence,g.enabled,g.version,c.enabled consent_enabled,c.consent_version,c.os_permission_state
        FROM devicecontrol.devices d JOIN devicecontrol.capability_grants g ON g.device_id=d.id AND g.capability='location'
        JOIN devicecontrol.device_consent_receipts c ON c.device_id=d.id AND c.capability='location'
        WHERE d.id=$1 AND d.account_id=$2 FOR UPDATE OF d,g,c`,[deviceId,accountId]);
      const r=rows[0];if(!r||r.status!=='active'||!r.enabled||!r.consent_enabled||r.os_permission_state!=='granted'||r.version!==expectedGrantVersion||r.consent_version!==expectedConsentVersion)return {status:'rejected'};
      const dup=await c.query('SELECT 1 FROM devicecontrol.location_samples WHERE device_id=$1 AND event_id=$2',[deviceId,sample.eventId]);if(dup.rowCount)return {status:'duplicate'};
      if(sample.sequence<=Number(r.last_location_sequence))return {status:'stale_sequence'};
      await c.query('INSERT INTO devicecontrol.location_samples(id,device_id,event_id,sequence,latitude,longitude,accuracy_m,observed_at,received_at) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)',[id,deviceId,sample.eventId,sample.sequence,sample.latitude,sample.longitude,sample.accuracyMeters,sample.observedAt,receivedAt]);
      await c.query('UPDATE devicecontrol.devices SET last_location_sequence=$2,last_seen_at=$3 WHERE id=$1',[deviceId,sample.sequence,receivedAt]);return {status:'accepted'};
    });
  }
  async listLocationSamples({accountId,deviceId,limit=25,cursor=null}) {
    const pageLimit=Math.min(100,Math.max(1,limit)); const after=decodePageCursor(cursor);
    const {rows}=await this.pool.query(`SELECT l.*,${cursorTimestampSql('l.received_at')} FROM devicecontrol.location_samples l JOIN devicecontrol.devices d ON d.id=l.device_id
      WHERE d.id=$1 AND d.account_id=$2 AND l.received_at>=now()-interval '7 days' AND ($3::timestamptz IS NULL OR (l.received_at,l.id)<($3::timestamptz,$4::uuid))
      ORDER BY l.received_at DESC,l.id DESC LIMIT $5`,[deviceId,accountId,after?.at??null,after?.id??null,pageLimit]);
    return {items:rows.map(r=>({id:r.id,latitude:r.latitude,longitude:r.longitude,accuracyMeters:r.accuracy_m,observedAt:r.observed_at,receivedAt:r.received_at})),nextCursor:rows.length===pageLimit?encodePageCursor(rows.at(-1),'cursor_at'):null};
  }
  async listUserFiles({accountId,deviceId,limit=25,cursor=null}) {
    const pageLimit=Math.min(100,Math.max(1,limit)); const after=decodePageCursor(cursor);
    const {rows}=await this.pool.query(`SELECT f.*,${cursorTimestampSql('f.created_at')} FROM devicecontrol.user_files f WHERE f.device_id=$1 AND f.account_id=$2 AND f.deleted_at IS NULL
      AND ($3::timestamptz IS NULL OR (f.created_at,f.id)<($3::timestamptz,$4::uuid)) ORDER BY f.created_at DESC,f.id DESC LIMIT $5`,[deviceId,accountId,after?.at??null,after?.id??null,pageLimit]);
    return {items:rows.map(r=>({id:r.id,displayName:r.display_name,mimeType:r.mime_type,sizeBytes:Number(r.size_bytes),sha256:r.sha256,scanStatus:r.scan_status,createdAt:r.created_at})),nextCursor:rows.length===pageLimit?encodePageCursor(rows.at(-1),'cursor_at'):null};
  }
  async getNotificationAppAllowlist({accountId,deviceId,requiredOwnerGrantVersion='owner-grant-v1',requiredConsentVersion=NOTIFICATION_DISCLOSURE_VERSION,requiredAllowlistVersion=NOTIFICATION_DISCLOSURE_VERSION,requiredPrivacyNoticeVersion='privacy-notice-v3'}) {
    return this.transaction(async(client)=>{
      // Serialize this summary read with grant/consent/notice revocation in the
      // same account -> device -> grant -> consent -> allowlist order as history.
      const account=await client.query('SELECT status,deleted_at,deletion_requested_at,collection_paused_at FROM devicecontrol.accounts WHERE id=$1 FOR SHARE',[accountId]);
      const a=account.rows[0]; if(!a)return null;
      const device=await client.query('SELECT status,privacy_notice_version,privacy_notice_accepted_at FROM devicecontrol.devices WHERE id=$1 AND account_id=$2 FOR SHARE',[deviceId,accountId]);
      const d=device.rows[0]; if(!d)return null;
      const grant=await client.query("SELECT enabled,grant_version FROM devicecontrol.capability_grants WHERE device_id=$1 AND capability='selected_notification_metadata' FOR SHARE",[deviceId]);
      const g=grant.rows[0];
      const consent=await client.query("SELECT enabled,consent_version,os_permission_state FROM devicecontrol.device_consent_receipts WHERE device_id=$1 AND capability='selected_notification_metadata' FOR SHARE",[deviceId]);
      const c=consent.rows[0];
      const allowlist=await client.query('SELECT packages,version,grant_version,updated_at FROM devicecontrol.notification_app_allowlists WHERE device_id=$1 FOR SHARE',[deviceId]);
      const n=allowlist.rows[0]; if(!n)return {packages:[],enabled:false,version:0,grantVersion:'notification-metadata-v2',updatedAt:null};
      const acceptedAt=d.privacy_notice_accepted_at instanceof Date?d.privacy_notice_accepted_at.toISOString():d.privacy_notice_accepted_at;
      const authorized=a.status==='active'&&a.deleted_at==null&&a.deletion_requested_at==null&&a.collection_paused_at==null&&
        d.status==='active'&&hasCurrentPrivacyNotice({version:d.privacy_notice_version,acceptedAt,requiredVersion:requiredPrivacyNoticeVersion,now:new Date().toISOString()})&&
        g?.enabled===true&&g.grant_version===requiredOwnerGrantVersion&&c?.enabled===true&&
        c.consent_version===requiredConsentVersion&&c.os_permission_state==='granted'&&n.grant_version===requiredAllowlistVersion&&Array.isArray(n.packages)&&n.packages.length>0;
      const value={packages:n.packages??[],enabled:Array.isArray(n.packages)&&n.packages.length>0,version:Number(n.version??0),grantVersion:n.grant_version??'notification-metadata-v2',updatedAt:n.updated_at??null};
      if(authorized){
        const stats=await client.query(`SELECT (SELECT max(e.received_at) FROM devicecontrol.notification_metadata_events e WHERE e.device_id=$1) last_notification_at,
          (SELECT count(*)::int FROM devicecontrol.notification_metadata_events e WHERE e.device_id=$1 AND e.received_at>=now()-interval '30 days') event_count`,[deviceId]);
        value.lastNotificationAt=stats.rows[0].last_notification_at??null;
        value.eventCount=Number(stats.rows[0].event_count??0);
      }
      return value;
    });
  }
  async deleteNotificationHistoryAtomically({accountId,deviceId,userId}) {
    return this.transaction(async(c)=>{
      const owner=await c.query("SELECT 1 FROM devicecontrol.account_members WHERE account_id=$1 AND user_id=$2 AND role='owner' FOR SHARE",[accountId,userId]);
      if(!owner.rowCount)return {status:'forbidden'};
      const device=await c.query("SELECT id FROM devicecontrol.devices WHERE id=$1 AND account_id=$2 AND status='active' FOR UPDATE",[deviceId,accountId]);
      if(!device.rowCount)return {status:'not_found'};
      const deleted=await c.query('DELETE FROM devicecontrol.notification_metadata_events WHERE device_id=$1',[deviceId]);
      await c.query(`INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome,safe_metadata)
        VALUES($1,$2,'user',$3,'notification_history.deleted','device',$4,'success',jsonb_build_object('deletedCount',$5::int))`,[randomUUID(),accountId,userId,deviceId,deleted.rowCount]);
      return {status:'deleted',deletedCount:deleted.rowCount};
    });
  }
  async replaceNotificationAppAllowlistAtomically({accountId,deviceId,expectedVersion,next,forceDisable}) {
    return this.transaction(async(c)=>{
      const account=await c.query("SELECT id FROM devicecontrol.accounts WHERE id=$1 AND status='active' AND deletion_requested_at IS NULL FOR SHARE",[accountId]);if(!account.rowCount)return {status:'unavailable'};
      const owner=await c.query("SELECT 1 FROM devicecontrol.account_members WHERE account_id=$1 AND user_id=$2 AND role='owner' FOR SHARE",[accountId,next.updatedByUserId]);if(!owner.rowCount)return {status:'forbidden'};
      const d=await c.query("SELECT id FROM devicecontrol.devices WHERE id=$1 AND account_id=$2 AND status='active' FOR UPDATE",[deviceId,accountId]); if(!d.rowCount)return {status:'not_found'};
      const r=await c.query(`INSERT INTO devicecontrol.notification_app_allowlists(device_id,packages,version,grant_version,updated_by_user_id,updated_at)
        VALUES($1,$2,1,$3,$4,now()) ON CONFLICT(device_id) DO UPDATE SET packages=EXCLUDED.packages,version=devicecontrol.notification_app_allowlists.version+1,grant_version=EXCLUDED.grant_version,updated_by_user_id=EXCLUDED.updated_by_user_id,updated_at=now()
        WHERE devicecontrol.notification_app_allowlists.version=$5 RETURNING *`,[deviceId,JSON.stringify(next.packages),next.grantVersion,next.updatedByUserId,expectedVersion]);
      if(r.rowCount)await c.query(`INSERT INTO devicecontrol.security_audit_events(id,account_id,actor_type,actor_id,action,target_type,target_id,outcome)
        VALUES($1,$2,'user',$3,'notification_allowlist.updated','device',$4,'success')`,[randomUUID(),accountId,next.updatedByUserId,deviceId]);
      return r.rowCount?{status:'updated',...r.rows[0]}:{status:'stale'};
    });
  }
  async consumeAtomically({key,limit,windowMs,now}) {
    const start=new Date(now), expiry=new Date(now+windowMs);
    const {rows}=await this.pool.query(`INSERT INTO devicecontrol.rate_limit_buckets(bucket_key,window_started_at,count,expires_at) VALUES($1,$2,1,$3)
      ON CONFLICT(bucket_key) DO UPDATE SET window_started_at=CASE WHEN devicecontrol.rate_limit_buckets.window_started_at <= $2 - ($4 * interval '1 millisecond') THEN $2 ELSE devicecontrol.rate_limit_buckets.window_started_at END,
      count=CASE WHEN devicecontrol.rate_limit_buckets.window_started_at <= $2 - ($4 * interval '1 millisecond') THEN 1 ELSE devicecontrol.rate_limit_buckets.count+1 END,expires_at=$3
      RETURNING count,window_started_at`,[key,start,expiry,windowMs]);
    const r=rows[0],allowed=r.count<=limit; return {allowed,remaining:Math.max(0,limit-r.count),retryAfterSeconds:Math.ceil((new Date(r.window_started_at).getTime()+windowMs-now)/1000)};
  }
}

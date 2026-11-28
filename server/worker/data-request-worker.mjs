import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';
import { DataRequestRepository } from '../db/data-request-repository.mjs';
import { closeDatabasePool } from '../db/pool.mjs';
import { createObjectStorage } from '../storage/s3-object-storage.mjs';
import { isWorkerSchemaReady } from './schema-readiness.mjs';

export { isWorkerSchemaReady } from './schema-readiness.mjs';

const workerId = process.env.WORKER_ID || randomUUID();
const pollMs = Math.min(30000, Math.max(250, Number(process.env.WORKER_POLL_INTERVAL_MS) || 1500));
const repository = new DataRequestRepository();
const storage = (() => { try { return createObjectStorage(process.env); } catch { return null; } })();
let stopping = false;
const stopController = new AbortController();

export async function waitForWorkerDelay(delayMs, signal) {
  try {
    await sleep(delayMs, undefined, { signal });
    return true;
  } catch (error) {
    if (error?.name === 'AbortError') return false;
    throw error;
  }
}
const safeDatabaseErrorLabel = (error) => {
  const name = typeof error?.name === 'string' && /^[A-Za-z][A-Za-z0-9]{0,39}$/.test(error.name) ? error.name : 'Error';
  const code = [error?.code, error?.cause?.code].find((value) => typeof value === 'string' && /^[A-Za-z0-9_]{1,48}$/.test(value));
  if (code) return `${name}:${code}`;
  const message = `${error?.message ?? ''} ${error?.cause?.message ?? ''}`.toLowerCase();
  const classifications = [
    [/password authentication failed|authentication failed/, 'authentication_failed'],
    [/no pg_hba\.conf entry|not allowed to connect/, 'access_policy_rejected'],
    [/self[- ]signed certificate|unable to verify the first certificate|certificate has expired/, 'tls_certificate_rejected'],
    [/does not exist.*database|database .* does not exist/, 'database_not_found'],
    [/role .* does not exist|user .* does not exist/, 'database_role_not_found'],
    [/getaddrinfo|name or service not known|temporary failure in name resolution/, 'dns_resolution_failed'],
    [/timeout|timed out/, 'connection_timeout'],
    [/client password must be a string|SASL.*password/, 'database_password_invalid'],
    [/does not support ssl|ssl.*not supported|ssl is not enabled/, 'tls_not_supported'],
    [/database_ssl=require is mandatory/, 'database_ssl_policy_rejected'],
    [/database_url is required/, 'database_url_missing'],
  ];
  return `${name}:${classifications.find(([pattern]) => pattern.test(message))?.[1] ?? 'unclassified'}`;
};

export async function shutdownWorkerResources({ storageAdapter = storage, closeDatabase = closeDatabasePool } = {}) {
  try { await storageAdapter?.close?.(); }
  finally { await closeDatabase(); }
}

export async function processExpiredUploadIntentCleanup(repository, storageAdapter, workerId, now = new Date(), limit = 25) {
  if (!storageAdapter || typeof storageAdapter.deleteObjectKey !== 'function' || typeof storageAdapter.deleteQuarantineObjects !== 'function') return 0;
  const intents = await repository.listExpiredUploadIntents({ now, limit });
  let cleaned = 0;
  for (const intent of intents) {
    const result = await repository.cleanupExpiredUploadIntentAtomically({
      accountId: intent.account_id, intentId: intent.id, objectKey: intent.object_key, workerId, now,
      cleanupStorage: async ({ objectKey, uploadUrlExpiresAt }) => {
        await storageAdapter.deleteQuarantineObjects({ objectKey, uploadUrlExpiresAt });
        await storageAdapter.deleteObjectKey({ objectKey, uploadUrlExpiresAt });
      },
    });
    if (!['cleaned', 'not_found', 'consumed', 'not_expired'].includes(result.status)) {
      throw Object.assign(new Error('Expired upload intent cleanup could not be committed.'), { code: 'upload_intent_cleanup_failed' });
    }
    if(result.status==='cleaned')cleaned++;
  }
  return cleaned;
}

export async function processOneDataRequest(repository, workerId, now = new Date(), storageAdapter = null, { leaseMs = 300000, leaseRenewalIntervalMs = 60000 } = {}) {
  const job = await repository.claimDataRequestJob({ workerId, now, leaseMs });
  if (!job) return false;
  const activeLeaseMs = Math.max(1, Math.floor(job.leaseMs ?? leaseMs));
  const renewalIntervalMs = Math.max(1, Math.min(Math.floor(activeLeaseMs / 2), Math.floor(leaseRenewalIntervalMs)));
  const claimedAt = new Date(job.lockedAt ?? now).getTime();
  let lastLeaseRenewedAt = Number.isFinite(claimedAt) ? claimedAt : Date.now();
  let leaseLost=false;
  let renewalPromise=null;
  const leaseTimer=typeof repository.renewDataRequestJobLease==='function'
    ? setInterval(()=>{
      if(renewalPromise||leaseLost)return;
      renewalPromise=(async()=>{
        try{
          const renewalAt=new Date();
          const renewed=await repository.renewDataRequestJobLease({job,now:renewalAt,leaseMs:activeLeaseMs});
          if(renewed?.status!=='renewed')leaseLost=true;
          else lastLeaseRenewedAt=renewalAt.getTime();
        }catch{leaseLost=true;}
        finally{renewalPromise=null;}
      })();
    },renewalIntervalMs)
    : null;
  leaseTimer?.unref?.();
  const assertLease=()=>{if(leaseLost||Date.now()-lastLeaseRenewedAt>=activeLeaseMs){leaseLost=true;throw Object.assign(new Error('Data-request worker lease was lost or expired.'),{code:'job_lease_lost'});}};
  try {
    if (job.type === 'export') {
      const payload = await repository.buildAccountExportSnapshot({
        accountId: job.accountId,
        requiredOwnerGrantVersion: process.env.OWNER_GRANT_VERSION ?? 'owner-grant-v1',
        requiredDeviceHealthConsentVersion: process.env.DEVICE_CONSENT_VERSION ?? 'device-consent-v1',
        requiredPrivacyNoticeVersion: process.env.DEVICE_PRIVACY_NOTICE_VERSION ?? 'privacy-notice-v3',
      });
      assertLease();
      await repository.completeExportJob({ job, payload, now: new Date(), leaseMs: activeLeaseMs });
    } else if (job.type === 'delete') {
      const cleanup=await repository.listAccountStorageCleanup({accountId:job.accountId});
      assertLease();
      const activeIntents=cleanup.intents.filter((intent)=>new Date(intent.expires_at).getTime()+60000>new Date(now).getTime());
      if(activeIntents.length){
        const nextExpiry=activeIntents.reduce((earliest,intent)=>new Date(new Date(intent.expires_at).getTime()+60000)<earliest?new Date(new Date(intent.expires_at).getTime()+60000):earliest,new Date(new Date(activeIntents[0].expires_at).getTime()+60000));
        assertLease();await repository.deferDataRequestJob({job,availableAt:nextExpiry,reason:'upload_intents_pending',now:new Date(),leaseMs:activeLeaseMs});
        return true;
      }
      if((cleanup.files.length||cleanup.intents.length)&&(!storageAdapter||typeof storageAdapter.deleteObjectKey!=='function'||typeof storageAdapter.deleteQuarantineObjects!=='function')){
        assertLease();await repository.deferDataRequestJob({job,availableAt:new Date(Date.now()+5*60*1000),reason:'storage_cleanup_required',now:new Date(),leaseMs:activeLeaseMs});
        return true;
      }
      for(const file of cleanup.files){
        if(!file.upload_url_expires_at)throw Object.assign(new Error('A stored file has no trusted upload URL expiry; operator inventory/backfill is required.'),{code:'upload_url_expiry_unknown'});
      }
      const objectKeyExpiries=new Map();
      for(const record of [...cleanup.files,...cleanup.intents]){
        const expiry=record.upload_url_expires_at??record.expires_at;
        const prior=objectKeyExpiries.get(record.object_key);
        if(!prior||Date.parse(expiry)>Date.parse(prior))objectKeyExpiries.set(record.object_key,expiry);
      }
      for(const [objectKey,uploadUrlExpiresAt] of objectKeyExpiries){
        assertLease();
        await storageAdapter.deleteObjectKey({objectKey,uploadUrlExpiresAt});
        assertLease();
        await storageAdapter.deleteQuarantineObjects({objectKey,uploadUrlExpiresAt});
      }
      for(const file of cleanup.files){
        assertLease();
        const deleted=await repository.markUserFileDeletedAtomically({
          accountId:job.accountId,deviceId:file.device_id,fileId:file.id,
          objectVersionId:file.object_version_id,userId:workerId,actorType:'system',
        });
        if(!['deleted','not_found'].includes(deleted.status))throw Object.assign(new Error('File metadata cleanup could not be committed.'),{code:'file_cleanup_failed'});
      }
      for(const intent of cleanup.intents){
        assertLease();
        const removed=await repository.removeExpiredUploadIntentAtomically({
          accountId:job.accountId,intentId:intent.id,objectKey:intent.object_key,workerId,now:new Date(),
        });
        if(!['cleaned','not_found'].includes(removed.status))throw Object.assign(new Error('Expired upload intent cleanup could not be committed.'),{code:'upload_intent_cleanup_failed'});
      }
      assertLease();
      await repository.completeDeleteJob({ job, now: new Date(), leaseMs: activeLeaseMs });
    } else {
      throw Object.assign(new Error('Unsupported job type.'), { code: 'unsupported_job_type' });
    }
    process.stdout.write('Data request completed: ' + job.dataRequestId + '\n');
  } catch (error) {
    if(error?.code==='job_lease_lost'||leaseLost){
      process.stderr.write('Data request ' + job.dataRequestId + ' lease_lost; another worker may reclaim it after expiry\n');
    }else{
      const result = await repository.failDataRequestJob({job,errorCode:error?.code||'worker_error',now:new Date(),leaseMs:activeLeaseMs});
      process.stderr.write('Data request ' + job.dataRequestId + ' ' + result.status + ' (' + (error?.code || 'worker_error') + ')\n');
    }
  } finally {
    if(leaseTimer)clearInterval(leaseTimer);
    if(renewalPromise)await renewalPromise;
  }
  return true;
}

async function main() {
  process.stdout.write('Mobile Tracker background worker started: ' + workerId + '\n');
  let schemaPendingLogged = false;
  while (!stopping) {
    try {
      if (!await isWorkerSchemaReady(repository)) {
        if (!schemaPendingLogged) process.stderr.write('Worker paused (schema_migrations_pending)\n');
        schemaPendingLogged = true;
        await waitForWorkerDelay(Math.max(pollMs, 30000), stopController.signal);
        continue;
      }
      schemaPendingLogged = false;
    } catch (error) {
      process.stderr.write('Worker database check failed (' + safeDatabaseErrorLabel(error) + ')\n');
      await waitForWorkerDelay(Math.max(pollMs, 30000), stopController.signal);
      continue;
    }
    await repository.reapExhaustedJobs({ now: new Date() }).catch((error) => {
      process.stderr.write('Worker maintenance failed (' + safeDatabaseErrorLabel(error) + ')\n');
    });
    await processExpiredUploadIntentCleanup(repository, storage, workerId, new Date()).catch((error) => {
      process.stderr.write('Expired upload cleanup failed (' + (error?.code || 'storage_cleanup_error') + ')\n');
    });
    const processed = await processOneDataRequest(repository, workerId, new Date(), storage).catch((error) => {
      process.stderr.write('Worker cycle failed (' + safeDatabaseErrorLabel(error) + ')\n');
      return false;
    });
    if (!processed) await waitForWorkerDelay(pollMs, stopController.signal);
  }
}

const entry = process.argv[1] && new URL(import.meta.url).pathname.toLowerCase().endsWith(process.argv[1].replace(/\\/g, '/').toLowerCase());
if (entry) {
  const stop = () => { stopping = true; stopController.abort(); };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  main().finally(() => shutdownWorkerResources()).catch(() => { process.exitCode = 1; });
}

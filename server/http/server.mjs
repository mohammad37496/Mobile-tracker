import { createServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname,resolve } from 'node:path';
import { getDatabasePool, closeDatabasePool } from '../db/pool.mjs';
import { DataRequestRepository } from '../db/data-request-repository.mjs';
import { createFileUploadIntent, completeFileUpload } from '../core/upload-intents.mjs';
import { createObjectStorage } from '../storage/s3-object-storage.mjs';
import { authenticateRequest } from './auth.mjs';
import { createEnrollmentChallenge,redeemEnrollmentChallenge } from '../core/enrollment-challenges.mjs';
import { rotateDeviceRefreshToken,revokeDeviceCredentials } from '../core/device-credentials.mjs';
import { ingestDeviceEvent } from '../core/event-ingestion.mjs';
import { ingestLocationSample } from '../core/location-samples.mjs';
import { updateNotificationAppAllowlist,ingestNotificationMetadataBatch,NOTIFICATION_DISCLOSURE_VERSION,parseApprovedNotificationPackages } from '../core/notification-metadata.mjs';
import { applyCapabilityUpdate,applyOwnerCapabilityGrant,PolicyError } from '../core/capability-policy.mjs';
import { consumeRateLimit } from '../core/rate-limit-policy.mjs';
import { verifyOwnerPassword,hashOwnerPassword,issueOwnerSession,csrfToken } from './owner-password-auth.mjs';
import { randomBytes,randomUUID as uuid,timingSafeEqual } from 'node:crypto';
import { hashOpaqueToken } from '../core/device-credentials.mjs';
import { isValidDeviceInfo } from '../core/device-info.mjs';
import { isProductCapability } from '../core/product-scope.mjs';
import { normalizeDeviceAssetCode } from '../core/device-asset-code.mjs';
import { publicPrivacyDisclosure } from '../core/public-privacy-disclosure.mjs';
import { sealPushToken, createFirebasePushSender } from '../core/firebase-push.mjs';
import { WORKER_SCHEMA_REQUIRED_RELATIONS, WORKER_SCHEMA_REQUIRED_MIGRATIONS } from '../worker/schema-readiness.mjs';

const defaultRepo=new DataRequestRepository();
const sourceWebRoot=resolve(dirname(fileURLToPath(import.meta.url)),'../../web');
const webRoot=existsSync(resolve(sourceWebRoot,'dist'))?resolve(sourceWebRoot,'dist'):sourceWebRoot;
const MAX_BODY=1024*1024;
const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const constantTextEqual=(left,right)=>{const a=Buffer.from(String(left)),b=Buffer.from(String(right));return a.length===b.length&&timingSafeEqual(a,b);};
const validOwnerPasswordHash=(value)=>{
  if(typeof value!=='string')return false;
  const parts=value.split('$');
  if(parts.length!==6||parts[0]!=='scrypt')return false;
  const N=Number(parts[1]),r=Number(parts[2]),p=Number(parts[3]);
  if(!Number.isInteger(N)||N<16384||N>65536||(N&(N-1))!==0||r!==8||p!==1||
    !/^[A-Za-z0-9_-]+$/.test(parts[4])||!/^[A-Za-z0-9_-]+$/.test(parts[5]))return false;
  const salt=Buffer.from(parts[4],'base64url'),key=Buffer.from(parts[5],'base64url');
  return salt.length>=16&&salt.length<=32&&key.length===64;
};
const validOwnerConfig=(username,userId,accountId,passwordHash)=>typeof username==='string'&&username.length>=1&&username.length<=80&&typeof userId==='string'&&userId.trim().length>=1&&userId.length<=255&&UUID.test(accountId)&&validOwnerPasswordHash(passwordHash);
const validDisclosureVersion=(value)=>typeof value==='string'&&value.trim().length>0&&value.length<=32;
const CURRENT_DEVICE_PRIVACY_NOTICE_VERSION='privacy-notice-v3';
const MEMBER_USERNAME=/^[A-Za-z0-9][A-Za-z0-9._-]{2,31}$/;
const DUMMY_MEMBER_PASSWORD_HASH=hashOwnerPassword('dummy-member-password-not-a-real-account');
const hasRecentAuthentication=(principal,now=Date.now())=>Number.isFinite(Number(principal?.authTime))&&Number(principal.authTime)<=now/1000+60&&Number(principal.authTime)>=now/1000-300;
const validPrivacyNoticeReceipt=(version,acceptedAt,requiredVersion,now=Date.now())=>validDisclosureVersion(requiredVersion)&&version===requiredVersion&&
  typeof acceptedAt==='string'&&Number.isFinite(Date.parse(acceptedAt))&&new Date(Date.parse(acceptedAt)).toISOString()===acceptedAt&&Date.parse(acceptedAt)<=now+5*60*1000;
const isHttpsOrigin=(value)=>{try{const url=new URL(value);return url.protocol==='https:'&&url.origin===value&&!url.username&&!url.password;}catch{return false;}};
function ownerAuthenticationConfigReady(env){
  const username=env.OWNER_USERNAME,userId=env.OWNER_USER_ID,accountId=env.OWNER_ACCOUNT_ID;
  const ttl=Number(env.AUTH_JWT_MAX_TTL_SECONDS??900);
  return validOwnerConfig(username,userId,accountId,env.OWNER_PASSWORD_HASH)&&
    typeof env.AUTH_JWT_SECRET==='string'&&env.AUTH_JWT_SECRET.length>=32&&
    typeof env.AUTH_JWT_ISSUER==='string'&&env.AUTH_JWT_ISSUER.trim().length>0&&
    typeof env.AUTH_JWT_AUDIENCE==='string'&&env.AUTH_JWT_AUDIENCE.trim().length>0&&
    validDisclosureVersion(env.DEVICE_CONSENT_VERSION??'device-consent-v1')&&
    validDisclosureVersion(env.DEVICE_PRIVACY_NOTICE_VERSION??CURRENT_DEVICE_PRIVACY_NOTICE_VERSION)&&
    validDisclosureVersion(env.OWNER_GRANT_VERSION??'owner-grant-v1')&&
    Number.isSafeInteger(ttl)&&ttl>=60&&ttl<=3600&&
    (env.NODE_ENV!=='production'||isHttpsOrigin(env.WEB_ORIGIN));
}
const POLICY_HTTP_STATUS=Object.freeze({
  device_auth_required:401,invalid_refresh_token:401,refresh_replay:409,enrollment_invalid:410,enrollment_locked:429,
  file_size_not_allowed:413,
  unknown_capability:404,device_not_found:404,upload_intent_not_found:404,
  stale_capability_state:409,stale_owner_grant:409,stale_notification_allowlist:409,
  upload_intent_consumed:409,upload_intent_expired:409,upload_object_mismatch:409,upload_completion_rejected:409,upload_intent_invalidated_by_collection_pause:409,upload_url_expiry_unknown:409,
  owner_grant_missing:403,owner_role_required:403,privacy_notice_required:403,file_capability_disabled:403,installed_apps_disabled:403,
  location_disabled:403,notification_capability_disabled:403,notification_allowlist_empty:403,notification_app_not_allowed:403,account_collection_paused:403,
});
const DATABASE_CONNECTION_CODES = new Set(['ECONNREFUSED','ECONNRESET','ETIMEDOUT','EHOSTUNREACH','ENETUNREACH','ENOTFOUND','EAI_AGAIN','EPIPE']);
export const API_SCHEMA_REQUIRED_RELATIONS = Object.freeze([...WORKER_SCHEMA_REQUIRED_RELATIONS, 'devicecontrol.device_push_tokens']);
const requiredSchemaRelationChecks = API_SCHEMA_REQUIRED_RELATIONS
  .map((relation) => `to_regclass('${relation}') IS NOT NULL`)
  .join('\n          AND ');
const requiredSchemaMigrationChecks = WORKER_SCHEMA_REQUIRED_MIGRATIONS
  .map((version) => `EXISTS(SELECT 1 FROM devicecontrol.schema_migrations WHERE version='${version}')`)
  .join('\n          AND ');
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
export function policyHttpStatus(error){
  if(Number.isInteger(error?.status))return error.status;
  if(error?.code==='database_configuration_missing'||error?.code==='database_configuration_invalid'||
    DATABASE_CONNECTION_CODES.has(error?.code)||/^08[0-9A-Z]{3}$/.test(error?.code??''))return 503;
  if(error instanceof PolicyError){
    if(POLICY_HTTP_STATUS[error.code])return POLICY_HTTP_STATUS[error.code];
    if(error.code?.endsWith('_repository_required')||error.code?.endsWith('_storage_required'))return 503;
    return 422;
  }
  return 500;
}
const json=(res,status,value)=>{res.writeHead(status,{'content-type':'application/json; charset=utf-8','cache-control':'no-store','x-content-type-options':'nosniff'});res.end(value===undefined?'':JSON.stringify(value));};
const deviceResponse=(device)=>({id:device.id,label:device.label,assetCode:device.assetCode??null,manufacturer:device.manufacturer,model:device.model,androidVersion:device.androidVersion,androidSdk:device.androidSdk,appVersion:device.appVersion,status:device.status,lastSeenAt:device.lastSeenAt,createdAt:device.createdAt,batteryPercent:device.batteryPercent??null,charging:device.charging??null,batteryObservedAt:device.batteryObservedAt??null,syncIntervalMinutes:device.syncIntervalMinutes??15,syncRequestedAt:device.syncRequestedAt??null});
const notificationAllowlistResponse=(value)=>{const packages=Array.isArray(value?.packages)?value.packages:[];const result={packages,enabled:packages.length>0,version:Number(value?.version??0),grantVersion:value?.grantVersion??value?.grant_version??NOTIFICATION_DISCLOSURE_VERSION};const updatedAt=value?.updatedAt??value?.updated_at;const lastNotificationAt=value?.lastNotificationAt??value?.last_notification_at;const eventCount=value?.eventCount??value?.event_count;if(updatedAt!==undefined)result.updatedAt=updatedAt;if(lastNotificationAt!==undefined)result.lastNotificationAt=lastNotificationAt;if(eventCount!==undefined)result.eventCount=Number(eventCount);return result;};
async function body(req){let size=0,chunks=[];for await(const chunk of req){size+=chunk.length;if(size>MAX_BODY)throw Object.assign(new Error('Request body too large.'),{status:413,code:'payload_too_large'});chunks.push(chunk);}if(!size)return {};try{return JSON.parse(Buffer.concat(chunks).toString('utf8'));}catch{throw Object.assign(new Error('Invalid JSON body.'),{status:400,code:'invalid_json'});}}
function buildRoutes(repo,objectStorage,allowedUploadOrigins,allowedUploadMimeTypes,env,pushSender){
const route=(method,path,fn,publicRoute=false)=>({method,path,fn,publicRoute});
const approvedNotificationPackages=parseApprovedNotificationPackages(env.DEVICE_NOTIFICATION_APPROVED_PACKAGES);
const routes=[
 route('GET','/v1/privacy-notice',async()=>[200,{requiredVersion:env.DEVICE_PRIVACY_NOTICE_VERSION??'privacy-notice-v3',disclosure:publicPrivacyDisclosure(env),approvedNotificationPackages}],true),
 route('POST','/v1/auth/login',async({data,req,res})=>{
   const username=String(env.OWNER_USERNAME??''),userId=String(env.OWNER_USER_ID??''),accountId=String(env.OWNER_ACCOUNT_ID??''),passwordHash=env.OWNER_PASSWORD_HASH;
   const ttl=Number(env.AUTH_JWT_MAX_TTL_SECONDS??900);
   if(!validOwnerConfig(username,userId,accountId,passwordHash)||typeof env.AUTH_JWT_SECRET!=='string'||env.AUTH_JWT_SECRET.length<32||!env.AUTH_JWT_ISSUER||!env.AUTH_JWT_AUDIENCE||!Number.isSafeInteger(ttl)||ttl<60||ttl>3600)return [503,{error:'authentication_not_configured'}];
   if(env.NODE_ENV==='production'&&(!env.WEB_ORIGIN||req.headers.origin!==env.WEB_ORIGIN))return [403,{error:'origin_rejected'}];
   const supplied=typeof data?.username==='string'?data.username:'';const password=typeof data?.password==='string'?data.password:'';
   if(!data||Object.keys(data).some(key=>!['username','password'].includes(key)))return [422,{error:'invalid_login_request'}];
   let authenticatedUserId,authenticatedRole,authenticatedCredentialVersion=null;
   if(constantTextEqual(supplied,username)){
     if(!verifyOwnerPassword(password,passwordHash)||!await repo.isActiveAccountMember({accountId,userId,role:'owner'}))return [401,{error:'invalid_credentials'}];
     authenticatedUserId=userId;authenticatedRole='owner';
   }else{
     const normalized=MEMBER_USERNAME.test(supplied)?supplied.toLowerCase():'';
     const member=normalized?await repo.findAccountMemberCredential({accountId,username:normalized}):null;
     const passwordValid=verifyOwnerPassword(password,member?.passwordHash??DUMMY_MEMBER_PASSWORD_HASH);
     if(!member||!passwordValid||constantTextEqual(normalized,String(env.OWNER_USERNAME??'').toLowerCase()))return [401,{error:'invalid_credentials'}];
     authenticatedUserId=member.userId;authenticatedRole=member.role;authenticatedCredentialVersion=member.credentialVersion;
   }
   const token=issueOwnerSession({userId:authenticatedUserId,accountId,role:authenticatedRole,credentialVersion:authenticatedCredentialVersion??undefined,secret:env.AUTH_JWT_SECRET,issuer:env.AUTH_JWT_ISSUER,audience:env.AUTH_JWT_AUDIENCE,ttlSeconds:ttl});
   const csrf=csrfToken(),secure=env.NODE_ENV==='production'?'; Secure':'';
   res.setHeader('set-cookie',[`dc_session=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict${secure}; Max-Age=${ttl}`,`dc_csrf=${csrf}; Path=/; SameSite=Strict${secure}; Max-Age=${ttl}`]);
   return [200,{authenticated:true,role:authenticatedRole,csrfToken:csrf}];
 },true),
 route('GET','/v1/auth/session',async({principal})=>[200,{authenticated:true,role:principal.role}]),
 route('POST','/v1/auth/logout',async({res})=>{const secure=env.NODE_ENV==='production'?'; Secure':'';res.setHeader('set-cookie',[`dc_session=; Path=/; HttpOnly; SameSite=Strict${secure}; Max-Age=0`,`dc_csrf=; Path=/; SameSite=Strict${secure}; Max-Age=0`]);return [204];}),
 route('POST','/v1/auth/device/login',async({data})=>{
   const username=String(env.OWNER_USERNAME??''),userId=String(env.OWNER_USER_ID??''),accountId=String(env.OWNER_ACCOUNT_ID??''),passwordHash=env.OWNER_PASSWORD_HASH;
   if(!validOwnerConfig(username,userId,accountId,passwordHash))return [503,{error:'authentication_not_configured'}];
   const supplied=typeof data?.username==='string'?data.username:'';const password=typeof data?.password==='string'?data.password:'';
   const passwordValid=verifyOwnerPassword(password,passwordHash),usernameValid=constantTextEqual(supplied,username);
   if(!usernameValid||!passwordValid)return [401,{error:'invalid_credentials'}];
   const info=data?.deviceInfo,installationId=data?.installationId,label=data?.label??'Android device',consentVersion=env.DEVICE_CONSENT_VERSION??'device-consent-v1',requiredPrivacyNoticeVersion=env.DEVICE_PRIVACY_NOTICE_VERSION??'privacy-notice-v3';
   const allowedBody=new Set(['username','password','installationId','deviceInfo','label','privacyNoticeVersion','privacyNoticeAcceptedAt']);
   if(!data||Object.keys(data).some(key=>!allowedBody.has(key))||!UUID.test(installationId??'')||!isValidDeviceInfo(info)||typeof label!=='string'||!label.trim()||label.length>80)return [422,{error:'invalid_device_info'}];
   if(!validPrivacyNoticeReceipt(data.privacyNoticeVersion,data.privacyNoticeAcceptedAt,requiredPrivacyNoticeVersion))return [422,{error:'invalid_privacy_notice_receipt',requiredVersion:requiredPrivacyNoticeVersion}];
   if(!await repo.isActiveAccountMember({accountId,userId,role:'owner'}))return [401,{error:'invalid_credentials'}];
   const now=Date.now(),accessToken=randomBytes(32).toString('base64url'),refreshToken=randomBytes(32).toString('base64url'),familyId=uuid();
   const accessExpiresAt=new Date(now+300000).toISOString(),refreshExpiresAt=new Date(now+30*86400000).toISOString();
   const result=await repo.enrollPasswordAuthenticatedDeviceAtomically({accountId,userId,installationId,deviceInfo:info,label:label.trim(),consentVersion,privacyNoticeVersion:data.privacyNoticeVersion,privacyNoticeAcceptedAt:data.privacyNoticeAcceptedAt,requiredPrivacyNoticeVersion,now:new Date(now).toISOString(),credential:{familyId,accessTokenHash:hashOpaqueToken(accessToken),refreshTokenHash:hashOpaqueToken(refreshToken),accessExpiresAt,refreshExpiresAt}});
   if(result.status==='privacy_notice_required')return [422,{error:'invalid_privacy_notice_receipt',requiredVersion:requiredPrivacyNoticeVersion}];
   if(result.status!=='enrolled')return [401,{error:'invalid_credentials'}];
   return [201,{deviceId:result.deviceId,accessToken,accessExpiresAt,refreshToken,refreshExpiresAt}];
 },true),
 route('POST','/v1/enrollments',async({principal,data})=>{requireRole(principal,['owner']);const result=await createEnrollmentChallenge({accountId:principal.accountId,label:data.label,repository:repo});return [201,result];}),
 route('POST','/v1/enrollments/complete',async({data})=>[201,await redeemEnrollmentChallenge({...data,consentVersion:env.DEVICE_CONSENT_VERSION??'device-consent-v1',requiredPrivacyNoticeVersion:env.DEVICE_PRIVACY_NOTICE_VERSION??'privacy-notice-v3',repository:repo})],true),
 route('POST','/v1/auth/device/refresh',async({data})=>{if(!data||typeof data.refreshToken!=='string'||!UUID.test(data.requestId??''))throw Object.assign(new Error('Refresh token and requestId are required.'),{status:422,code:'invalid_refresh_request'});return [200,await rotateDeviceRefreshToken(data.refreshToken,repo,{requestId:data.requestId})];},true),
 route('GET','/v1/devices/me',async({principal})=>{const d=await repo.findDeviceById(principal.deviceId);return d?[200,deviceResponse(d)]:[404,{error:'not_found'}];}),
 route('POST','/v1/devices/me/push-token',async({principal,data})=>{if(!data||Object.keys(data).some(key=>key!=='token')||typeof data.token!=='string')return [422,{error:'invalid_push_token'}];const sealed=sealPushToken(data.token,env.FCM_TOKEN_ENCRYPTION_KEY);const result=await repo.saveDevicePushToken({accountId:principal.accountId,deviceId:principal.deviceId,sealedToken:sealed,requiredPrivacyNoticeVersion:env.DEVICE_PRIVACY_NOTICE_VERSION??'privacy-notice-v3',requiredDeviceConsentVersion:env.DEVICE_CONSENT_VERSION??'device-consent-v1',requiredOwnerGrantVersion:env.OWNER_GRANT_VERSION??'owner-grant-v1'});return result.status==='saved'?[204]:result.status==='privacy_notice_required'?[403,{error:'privacy_notice_required'}]:result.status==='paused'?[403,{error:'account_collection_paused'}]:result.status==='capability_disabled'?[403,{error:'capability_disabled'}]:[404,{error:'not_found'}];}),
 route('DELETE','/v1/devices/me/push-token',async({principal})=>{await repo.removeDevicePushToken({accountId:principal.accountId,deviceId:principal.deviceId});return [204];}),
 route('DELETE','/v1/devices/me',async({principal})=>{await repo.removeDevicePushToken({accountId:principal.accountId,deviceId:principal.deviceId});await revokeDeviceCredentials(principal.deviceId,repo,Date.now(),{type:'device',id:principal.deviceId});return [204];}),
 route('GET','/v1/devices/me/privacy-notice',async({principal})=>{const requiredVersion=env.DEVICE_PRIVACY_NOTICE_VERSION??'privacy-notice-v3';const receipt=await repo.getDevicePrivacyNotice({accountId:principal.accountId,deviceId:principal.deviceId,requiredVersion});return receipt?[200,receipt]:[404,{error:'not_found'}];}),
 route('POST','/v1/devices/me/privacy-notice',async({principal,data})=>{const requiredVersion=env.DEVICE_PRIVACY_NOTICE_VERSION??'privacy-notice-v3';if(!data||Object.keys(data).length!==2||Object.keys(data).some(key=>!['version','acceptedAt'].includes(key))||typeof data.version!=='string'||typeof data.acceptedAt!=='string'||!Number.isFinite(Date.parse(data.acceptedAt))||new Date(Date.parse(data.acceptedAt)).toISOString()!==data.acceptedAt||Date.parse(data.acceptedAt)>Date.now()+5*60*1000)return [422,{error:'invalid_privacy_notice_receipt'}];if(data.version!==requiredVersion)return [409,{error:'privacy_notice_version_mismatch',requiredVersion}];const result=await repo.recordDevicePrivacyNoticeReceiptAtomically({accountId:principal.accountId,deviceId:principal.deviceId,version:data.version,acceptedAt:data.acceptedAt,requiredVersion});return result.status==='accepted'?[200,{requiredVersion,...result}]:[404,{error:'not_found'}];}),
 route('POST','/v1/devices/me/heartbeat',async({principal,data})=>{const allowed=['requestId','sequence','observedAt','batteryPercent','charging','deviceInfo'];if(!data||Object.keys(data).some(k=>!allowed.includes(k))||!/^([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})$/i.test(data.requestId??'')||!Number.isSafeInteger(data.sequence)||data.sequence<1||!Number.isFinite(Date.parse(data.observedAt??''))||data.batteryPercent!==undefined&&(!Number.isInteger(data.batteryPercent)||data.batteryPercent<0||data.batteryPercent>100)||data.charging!==undefined&&typeof data.charging!=='boolean'||data.deviceInfo!==undefined&&!isValidDeviceInfo(data.deviceInfo))throw Object.assign(new Error('Invalid heartbeat.'),{status:422,code:'invalid_heartbeat'});const result=await repo.updateDeviceHeartbeat({accountId:principal.accountId,deviceId:principal.deviceId,health:{...data,observedAt:new Date(data.observedAt).toISOString()},receivedAt:new Date().toISOString(),requiredOwnerGrantVersion:env.OWNER_GRANT_VERSION??'owner-grant-v1',requiredDeviceConsentVersion:env.DEVICE_CONSENT_VERSION??'device-consent-v1',requiredPrivacyNoticeVersion:env.DEVICE_PRIVACY_NOTICE_VERSION??'privacy-notice-v3'});return result.status==='accepted'||result.status==='duplicate'?[202]:result.status==='paused'?[403,{error:'account_collection_paused'}]:result.status==='privacy_notice_required'?[403,{error:'privacy_notice_required'}]:result.status==='rejected'?[403,{error:'capability_disabled'}]:result.status==='stale'?[409,{error:'stale_sequence'}]:[404,{error:'not_found'}];}),
 route('GET','/v1/devices/me/capabilities',async({principal})=>{const settings=await repo.getAccountCollectionSettings({accountId:principal.accountId});const sync=await repo.getDeviceSyncSettings({accountId:principal.accountId,deviceId:principal.deviceId});const acceptedConsentVersion=env.DEVICE_CONSENT_VERSION??'device-consent-v1';return [200,{accountPaused:!settings||settings.status!=='active'||settings.deletionRequested||settings.collectionPaused,acceptedConsentVersion,acceptedNotificationConsentVersion:NOTIFICATION_DISCLOSURE_VERSION,approvedNotificationPackages,syncIntervalMinutes:sync?.syncIntervalMinutes??15,syncRequestedAt:sync?.syncRequestedAt??null,items:(await repo.getDeviceCapabilities({accountId:principal.accountId,deviceId:principal.deviceId,requiredOwnerGrantVersion:env.OWNER_GRANT_VERSION??'owner-grant-v1',requiredDeviceConsentVersion:acceptedConsentVersion,requiredNotificationConsentVersion:NOTIFICATION_DISCLOSURE_VERSION,requiredPrivacyNoticeVersion:env.DEVICE_PRIVACY_NOTICE_VERSION??'privacy-notice-v3'})).filter(item=>isProductCapability(item.capability))}];}),
 route('PUT','/v1/devices/me/capabilities/:capability/consent',async({principal,data,params})=>{const allowed=new Set(['enabled','expectedVersion','consentVersion','osPermissionState','userActionAt']);if(!isProductCapability(params.capability))return [404,{error:'not_found'}];if(!data||typeof data!=='object'||Array.isArray(data)||Object.keys(data).some(key=>!allowed.has(key))||typeof data.enabled!=='boolean'||!Number.isSafeInteger(data.expectedVersion)||data.expectedVersion<0||typeof data.consentVersion!=='string'||!data.consentVersion.trim()||data.consentVersion.length>32||!['granted','denied','not_required','unknown'].includes(data.osPermissionState)||typeof data.userActionAt!=='string'||!Number.isFinite(Date.parse(data.userActionAt))||new Date(Date.parse(data.userActionAt)).toISOString()!==data.userActionAt||Date.parse(data.userActionAt)>Date.now()+5*60*1000)throw Object.assign(new Error('Invalid device consent update.'),{status:422,code:'invalid_consent'});const requiredPrivacyNoticeVersion=env.DEVICE_PRIVACY_NOTICE_VERSION??'privacy-notice-v3';const current=await repo.getCapabilityGrant({accountId:principal.accountId,deviceId:principal.deviceId,capability:params.capability});if(!current)return [404,{error:'not_found'}];const accepted=params.capability==='selected_notification_metadata'?NOTIFICATION_DISCLOSURE_VERSION:env.DEVICE_CONSENT_VERSION??'device-consent-v1';const update={...data,capability:params.capability};const next=applyCapabilityUpdate({version:current.stateVersion},update,{acceptedConsentVersions:{[params.capability]:[accepted]},serverGrantEnabled:current.enabled});const result=await repo.updateDeviceConsent({accountId:principal.accountId,deviceId:principal.deviceId,capability:params.capability,update:{...update,enabled:next.enabled,userActionAt:new Date(data.userActionAt).toISOString()},receivedAt:new Date().toISOString(),requiredPrivacyNoticeVersion});return result.status==='updated'?[200,result]:result.status==='stale'?[409,{error:'stale'}]:result.status==='paused'?[403,{error:'account_collection_paused'}]:result.status==='privacy_notice_required'?[403,{error:'privacy_notice_required'}]:result.status==='grant_missing'?[403,{error:'owner_grant_missing'}]:[404,{error:'not_found'}];}),
 route('POST','/v1/devices/me/events',async({principal,data})=>{if(!Array.isArray(data.events)||data.events.length<1||data.events.length>100)throw Object.assign(new Error('Invalid event batch.'),{status:422,code:'invalid_event_batch'});let accepted=0,duplicates=0;for(const event of data.events){const result=await ingestDeviceEvent(principal.deviceId,event,repo,Date.now(),principal.accountId);if(result.status==='stale_sequence')return [409,{error:'stale_sequence',accepted,duplicates}];if(result.status==='paused')return [403,{error:'account_collection_paused',accepted,duplicates}];if(result.status==='rejected')return [403,{error:'capability_disabled',accepted,duplicates}];if(result.status==='accepted')accepted++;else duplicates++;}return [202,{accepted,duplicates}];}),
 route('POST','/v1/devices/me/location',async({principal,data})=>{const result=await ingestLocationSample({principal,sample:data,repository:repo});return result.status==='accepted'?[202,{status:'accepted'}]:result.status==='duplicate'?[202,{status:'duplicate'}]:result.status==='paused'?[403,{error:'account_collection_paused'}]:result.status==='rejected'?[403,{error:'capability_disabled'}]:[409,{error:result.status}];}),
 route('POST','/v1/devices/me/files/intents',async({principal,data})=>{if(!objectStorage||!allowedUploadOrigins.includes(new URL(env.OBJECT_STORAGE_ENDPOINT).origin))return [503,{error:'storage_provider_not_configured'}];return [201,await createFileUploadIntent({principal,request:data,repository:repo,storage:objectStorage,allowedUploadOrigins,allowedMimeTypes:allowedUploadMimeTypes,maxFileBytes:objectStorage.config?.maxBytes})];}),
 route('POST','/v1/devices/me/files/:fileId/complete',async({principal,params})=>{if(!objectStorage)return [503,{error:'storage_provider_not_configured'}];return [200,await completeFileUpload({principal,fileId:params.fileId,repository:repo,storage:objectStorage})];}),
 route('POST','/v1/devices/me/notification-metadata',async({principal,data})=>{if(!approvedNotificationPackages.length)return [403,{error:'notification_app_not_approved'}];if(!Array.isArray(data.events)||data.events.length<1||data.events.length>100)throw Object.assign(new Error('Invalid notification metadata batch.'),{status:422,code:'invalid_notification_batch'});const result=await ingestNotificationMetadataBatch({principal,events:data.events,repository:repo,approvedPackages:approvedNotificationPackages,requiredPrivacyNoticeVersion:env.DEVICE_PRIVACY_NOTICE_VERSION??'privacy-notice-v3',requiredOwnerGrantVersion:env.OWNER_GRANT_VERSION??'owner-grant-v1',requiredConsentVersion:NOTIFICATION_DISCLOSURE_VERSION});return result.status==='accepted'?[202,result]:result.status==='stale_sequence'?[409,{error:'stale_sequence'}]:result.status==='paused'?[403,{error:'account_collection_paused'}]:result.status==='privacy_notice_required'?[403,{error:'privacy_notice_required'}]:[403,{error:'capability_disabled'}];}),
 route('GET','/v1/devices/me/notification-apps',async({principal})=>{const value=await repo.getNotificationAppAllowlist({accountId:principal.accountId,deviceId:principal.deviceId,requiredOwnerGrantVersion:env.OWNER_GRANT_VERSION??'owner-grant-v1',requiredConsentVersion:NOTIFICATION_DISCLOSURE_VERSION,requiredAllowlistVersion:NOTIFICATION_DISCLOSURE_VERSION,requiredPrivacyNoticeVersion:env.DEVICE_PRIVACY_NOTICE_VERSION??'privacy-notice-v3'})??{packages:[],enabled:false,version:0,grantVersion:NOTIFICATION_DISCLOSURE_VERSION};return [200,notificationAllowlistResponse({...value,packages:value.packages.filter((name)=>approvedNotificationPackages.includes(name))})];}),
 route('GET','/v1/owner/devices',async({principal,url})=>{requireRole(principal,['owner','admin','reader']);const limit=Math.min(100,Math.max(1,Number(url.searchParams.get('limit')??25)||25));const page=await repo.listOwnedDevices({accountId:principal.accountId,limit,cursor:url.searchParams.get('cursor'),requiredOwnerGrantVersion:env.OWNER_GRANT_VERSION??'owner-grant-v1',requiredDeviceConsentVersion:env.DEVICE_CONSENT_VERSION??'device-consent-v1',requiredPrivacyNoticeVersion:env.DEVICE_PRIVACY_NOTICE_VERSION??'privacy-notice-v3'});return [200,{...page,items:page.items.map(deviceResponse)}];}),
 route('GET','/v1/owner/devices/:deviceId/battery-history',async({principal,params,url})=>{requireRole(principal,['owner','admin','reader']);const device=await repo.findOwnedDevice({accountId:principal.accountId,deviceId:params.deviceId});if(!device)return [404,{error:'not_found'}];const requested=Number(url.searchParams.get('limit')??24);const limit=Math.min(3000,Math.max(1,Number.isSafeInteger(requested)?requested:24));return [200,await repo.listBatteryHistory({accountId:principal.accountId,deviceId:params.deviceId,limit,requiredOwnerGrantVersion:env.OWNER_GRANT_VERSION??'owner-grant-v1',requiredDeviceConsentVersion:env.DEVICE_CONSENT_VERSION??'device-consent-v1',requiredPrivacyNoticeVersion:env.DEVICE_PRIVACY_NOTICE_VERSION??'privacy-notice-v3'})];}),
 route('GET','/v1/owner/security-events',async({principal,url})=>{requireRole(principal,['owner','admin','reader']);const limit=Math.min(100,Math.max(1,Number(url.searchParams.get('limit')??50)||50));const deviceId=url.searchParams.get('deviceId')||null,from=url.searchParams.get('from')||null,to=url.searchParams.get('to')||null,action=url.searchParams.get('action')||null;if(deviceId&&!UUID.test(deviceId)||from&&!Number.isFinite(Date.parse(from))||to&&!Number.isFinite(Date.parse(to))||action&&(action.length>100||!/^[a-z0-9._-]+$/i.test(action)))return [422,{error:'invalid_security_event_filter'}];return [200,await repo.listSecurityAuditEvents({accountId:principal.accountId,deviceId,from,to,action,limit,cursor:url.searchParams.get('cursor')})];}),
 route('GET','/v1/owner/session',async({principal})=>{requireRole(principal,['owner','admin','reader']);return [200,{role:principal.role}];}),
 route('GET','/v1/owner/members',async({principal})=>{requireRole(principal,['owner']);if(!hasRecentAuthentication(principal))return [401,{error:'recent_authentication_required'}];if(principal.accountId!==env.OWNER_ACCOUNT_ID)return [403,{error:'forbidden'}];return [200,{items:await repo.listAccountMembers({accountId:principal.accountId,actorUserId:principal.userId})}];}),
 route('POST','/v1/owner/members',async({principal,data})=>{requireRole(principal,['owner']);if(!hasRecentAuthentication(principal))return [401,{error:'recent_authentication_required'}];if(principal.accountId!==env.OWNER_ACCOUNT_ID)return [403,{error:'forbidden'}];if(!data||Object.keys(data).some(key=>!['userId','username','role','password'].includes(key))||!MEMBER_USERNAME.test(data.username??'')||!['admin','reader'].includes(data.role)||data.userId!==undefined&&(typeof data.userId!=='string'||!data.userId.trim()||data.userId.length>255)||data.password!==undefined&&(typeof data.password!=='string'||data.password.length<12||data.password.length>1024))return [422,{error:'invalid_member_request'}];const normalized=data.username.toLowerCase();if(normalized===String(env.OWNER_USERNAME??'').toLowerCase())return [409,{error:'member_username_unavailable'}];let passwordHash=null;try{if(data.password!==undefined)passwordHash=hashOwnerPassword(data.password);}catch{return [422,{error:'invalid_member_request'}];}const userId=data.userId??uuid();const result=await repo.upsertAccountMemberCredentialAtomically({accountId:principal.accountId,actorUserId:principal.userId,userId,username:normalized,role:data.role,passwordHash,now:new Date().toISOString()});return result.status==='created'?[201,result.member]:result.status==='updated'?[200,result.member]:result.status==='username_taken'?[409,{error:'member_username_unavailable'}]:result.status==='password_required'?[422,{error:'member_password_required'}]:result.status==='owner_protected'?[403,{error:'owner_membership_protected'}]:result.status==='forbidden'?[403,{error:'forbidden'}]:[404,{error:'not_found'}];}),
 route('DELETE','/v1/owner/members/:userId',async({principal,params})=>{requireRole(principal,['owner']);if(!hasRecentAuthentication(principal))return [401,{error:'recent_authentication_required'}];if(principal.accountId!==env.OWNER_ACCOUNT_ID)return [403,{error:'forbidden'}];if(typeof params.userId!=='string'||!params.userId.trim()||params.userId.length>255)return [422,{error:'invalid_member_id'}];const result=await repo.revokeAccountMemberAtomically({accountId:principal.accountId,actorUserId:principal.userId,userId:params.userId,now:new Date().toISOString()});return result.status==='revoked'?[204]:result.status==='owner_protected'?[403,{error:'owner_membership_protected'}]:result.status==='forbidden'?[403,{error:'forbidden'}]:[404,{error:'not_found'}];}),
 route('GET','/v1/owner/settings',async({principal})=>{requireRole(principal,['owner']);const settings=await repo.getAccountCollectionSettings({accountId:principal.accountId});return settings?.status==='active'?[200,{collectionPaused:settings.collectionPaused,deletionRequested:settings.deletionRequested,version:settings.version,updatedAt:settings.updatedAt}]:[404,{error:'not_found'}];}),
 route('PUT','/v1/owner/settings/global-pause',async({principal,data})=>{requireRole(principal,['owner']);if(!data||typeof data.collectionPaused!=='boolean'||!Number.isSafeInteger(data.expectedVersion)||data.expectedVersion<0||data.expectedVersion>2147483647)throw Object.assign(new Error('Invalid collection pause update.'),{status:400,code:'invalid_collection_pause'});if(!data.collectionPaused){const authTime=Number(principal.authTime);const nowSeconds=Date.now()/1000;if(!Number.isFinite(authTime)||authTime>nowSeconds+60||authTime<nowSeconds-300)return [401,{error:'recent_authentication_required'}];}const result=await repo.setAccountCollectionPauseAtomically({accountId:principal.accountId,userId:principal.userId,collectionPaused:data.collectionPaused,expectedVersion:data.expectedVersion,now:new Date().toISOString()});return result.status==='updated'||result.status==='unchanged'?[200,{collectionPaused:result.collectionPaused,deletionRequested:result.deletionRequested,version:result.version,updatedAt:result.updatedAt}]:result.status==='stale'?[409,{error:'stale_collection_pause',collectionPaused:result.collectionPaused,deletionRequested:result.deletionRequested,version:result.version}]:result.status==='deletion_requested'?[409,{error:'account_deletion_requested'}]:result.status==='forbidden'?[403,{error:'forbidden'}]:[404,{error:'not_found'}];}),
 route('GET','/v1/owner/devices/:deviceId/capabilities',async({principal,params})=>{requireRole(principal,['owner','admin','reader']);const d=await repo.findOwnedDevice({accountId:principal.accountId,deviceId:params.deviceId});if(!d)return [404,{error:'not_found'}];const settings=await repo.getAccountCollectionSettings({accountId:principal.accountId});const accountPaused=!settings||settings.status!=='active'||settings.deletionRequested||settings.collectionPaused;const acceptedGrantVersion=env.OWNER_GRANT_VERSION??'owner-grant-v1';const items=(await repo.getOwnerDeviceCapabilities({accountId:principal.accountId,deviceId:params.deviceId,requiredOwnerGrantVersion:acceptedGrantVersion,requiredDeviceConsentVersion:env.DEVICE_CONSENT_VERSION??'device-consent-v1',requiredNotificationConsentVersion:NOTIFICATION_DISCLOSURE_VERSION,requiredPrivacyNoticeVersion:env.DEVICE_PRIVACY_NOTICE_VERSION??'privacy-notice-v3'})).filter(item=>isProductCapability(item.capability));return [200,{items,acceptedGrantVersion,accountPaused}];}),
 route('PUT','/v1/owner/devices/:deviceId/sync-settings',async({principal,params,data})=>{requireRole(principal,['owner']);if(!data||Object.keys(data).some(key=>key!=='intervalMinutes')||![15,30,60].includes(data.intervalMinutes))return [422,{error:'invalid_sync_interval'}];const result=await repo.updateDeviceSyncIntervalAtomically({accountId:principal.accountId,deviceId:params.deviceId,intervalMinutes:data.intervalMinutes,userId:principal.userId});return result.status==='updated'?[200,result]:result.status==='forbidden'?[403,{error:'forbidden'}]:[404,{error:'not_found'}];}),
 route('POST','/v1/owner/devices/:deviceId/sync-now',async({principal,params})=>{requireRole(principal,['owner']);const result=await repo.requestDeviceSyncNowAtomically({accountId:principal.accountId,deviceId:params.deviceId,userId:principal.userId,now:new Date().toISOString(),requiredOwnerGrantVersion:env.OWNER_GRANT_VERSION??'owner-grant-v1',requiredDeviceConsentVersion:env.DEVICE_CONSENT_VERSION??'device-consent-v1'});if(result.status!=='requested')return result.status==='forbidden'?[403,{error:'forbidden'}]:result.status==='paused'?[403,{error:'account_collection_paused'}]:result.status==='capability_disabled'?[403,{error:'capability_disabled'}]:[404,{error:'not_found'}];let pushStatus='not_configured';const sealed=await repo.findDevicePushToken({accountId:principal.accountId,deviceId:params.deviceId});if(sealed){const delivery=await pushSender.sendSyncRequest(sealed,result.syncRequestedAt).catch(()=>({status:'failed'}));pushStatus=delivery.status;if(pushStatus==='invalid_token')await repo.removeDevicePushToken({accountId:principal.accountId,deviceId:params.deviceId});}return [202,{...result,pushStatus}];}),
 route('POST','/v1/owner/devices/:deviceId/revoke',async({principal,params})=>{requireRole(principal,['owner']);const d=await repo.findOwnedDevice({accountId:principal.accountId,deviceId:params.deviceId});if(!d)return [404,{error:'not_found'}];await repo.removeDevicePushToken({accountId:principal.accountId,deviceId:params.deviceId});await revokeDeviceCredentials(params.deviceId,repo,Date.now(),{type:'user',id:principal.userId});return [204];}),
 route('PUT','/v1/owner/devices/:deviceId/asset-code',async({principal,params,data})=>{requireRole(principal,['owner']);if(!data||Object.keys(data).length!==1||!Object.hasOwn(data,'assetCode'))return [422,{error:'invalid_asset_code'}];const assetCode=normalizeDeviceAssetCode(data.assetCode);if(!assetCode)return [422,{error:'invalid_asset_code'}];const result=await repo.updateDeviceAssetCodeAtomically({accountId:principal.accountId,deviceId:params.deviceId,assetCode,userId:principal.userId});return result.status==='updated'?[200,{assetCode:result.assetCode}]:result.status==='conflict'?[409,{error:'asset_code_conflict'}]:result.status==='forbidden'?[403,{error:'forbidden'}]:[404,{error:'not_found'}];}),
 route('PUT','/v1/owner/devices/:deviceId/capabilities/:capability',async({principal,params,data})=>{requireRole(principal,['owner']);if(!data||typeof data.enabled!=='boolean'||!Number.isSafeInteger(data.expectedVersion)||typeof data.grantVersion!=='string')throw Object.assign(new Error('Invalid capability grant update.'),{status:422,code:'invalid_grant_update'});if(!isProductCapability(params.capability))return [404,{error:'not_found'}];const device=await repo.findOwnedDevice({accountId:principal.accountId,deviceId:params.deviceId});if(!device)return [404,{error:'not_found'}];const current=await repo.getCapabilityGrant({accountId:principal.accountId,deviceId:params.deviceId,capability:params.capability});const accepted=env.OWNER_GRANT_VERSION??'owner-grant-v1';const update={...data,capability:params.capability};applyOwnerCapabilityGrant(principal,device,current,update,{acceptedGrantVersions:{[params.capability]:[accepted]}});const result=await repo.updateOwnerCapabilityGrant({accountId:principal.accountId,deviceId:params.deviceId,capability:params.capability,update,userId:principal.userId});return result.status==='updated'?[200,result]:result.status==='stale'?[409,{error:'stale'}]:result.status==='forbidden'?[403,{error:'forbidden'}]:[404,{error:'not_found'}];}),
 route('POST','/v1/owner/data-requests',async({principal,data})=>{requireRole(principal,['owner']);const authTime=Number(principal.authTime);const nowSeconds=Date.now()/1000;if(!Number.isFinite(authTime)||authTime>nowSeconds+60||authTime<nowSeconds-300)return [401,{error:'recent_authentication_required'}];if(!data||data.type!=='delete'||data.confirmation!=='I request account deletion.')return [400,{error:'invalid_request'}];const result=await repo.createDataRequest({accountId:principal.accountId,userId:principal.userId,type:data.type});return [result.duplicate?200:202,result];}),
 route('GET','/v1/owner/data-requests',async({principal,url})=>{requireRole(principal,['owner']);const limit=Math.min(50,Math.max(1,Number(url.searchParams.get('limit')??20)||20));return [200,await repo.listDataRequests({accountId:principal.accountId,limit,cursor:url.searchParams.get('cursor'),type:'delete'})];}),
 route('GET','/v1/owner/data-requests/:requestId',async({principal,params})=>{requireRole(principal,['owner']);const request=await repo.getDataRequestStatus({accountId:principal.accountId,requestId:params.requestId,type:'delete'});return request?[200,request]:[404,{error:'not_found'}];}),
 route('GET','/v1/owner/data-requests/:requestId/export',async({principal,params})=>{requireRole(principal,['owner']);const request=await repo.getDataRequestStatus({accountId:principal.accountId,requestId:params.requestId});if(!request||request.type!=='export')return [404,{error:'not_found'}];if(request.status!=='completed')return [409,{error:'export_not_ready',status:request.status}];const artifact=await repo.getDataRequestArtifact({accountId:principal.accountId,requestId:params.requestId,requiredOwnerGrantVersion:env.OWNER_GRANT_VERSION??'owner-grant-v1',requiredConsentVersion:NOTIFICATION_DISCLOSURE_VERSION,requiredAllowlistVersion:NOTIFICATION_DISCLOSURE_VERSION,requiredDeviceHealthConsentVersion:env.DEVICE_CONSENT_VERSION??'device-consent-v1',requiredPrivacyNoticeVersion:env.DEVICE_PRIVACY_NOTICE_VERSION??'privacy-notice-v3'});return artifact?[200,artifact.payload]:[410,{error:'export_expired'}];}),
 route('GET','/v1/owner/devices/:deviceId/notification-apps',async({principal,params})=>{requireRole(principal,['owner']);const d=await repo.findOwnedDevice({accountId:principal.accountId,deviceId:params.deviceId});if(!d)return [404,{error:'not_found'}];const value=await repo.getNotificationAppAllowlist({accountId:principal.accountId,deviceId:params.deviceId,requiredOwnerGrantVersion:env.OWNER_GRANT_VERSION??'owner-grant-v1',requiredConsentVersion:NOTIFICATION_DISCLOSURE_VERSION,requiredAllowlistVersion:NOTIFICATION_DISCLOSURE_VERSION,requiredPrivacyNoticeVersion:env.DEVICE_PRIVACY_NOTICE_VERSION??'privacy-notice-v3'})??{packages:[],enabled:false,version:0,grantVersion:NOTIFICATION_DISCLOSURE_VERSION,updatedAt:null};return [200,notificationAllowlistResponse({...value,packages:value.packages.filter((name)=>approvedNotificationPackages.includes(name))})];}),
 route('GET','/v1/owner/devices/:deviceId/events',async({principal,params,url})=>{requireRole(principal,['owner','admin','reader']);const d=await repo.findOwnedDevice({accountId:principal.accountId,deviceId:params.deviceId});if(!d)return [404,{error:'not_found'}];const limit=Math.min(100,Math.max(1,Number(url.searchParams.get('limit')??25)||25));return [200,await repo.listDeviceEvents({accountId:principal.accountId,deviceId:params.deviceId,limit,cursor:url.searchParams.get('cursor')})];}),
 route('GET','/v1/owner/devices/:deviceId/notification-metadata',async({principal,params,url})=>{requireRole(principal,['owner']);const d=await repo.findOwnedDevice({accountId:principal.accountId,deviceId:params.deviceId});if(!d)return [404,{error:'not_found'}];const requested=Number(url.searchParams.get('limit')??25);const limit=Math.min(100,Math.max(1,Number.isSafeInteger(requested)?requested:25));const packageName=url.searchParams.get('package')||null,search=url.searchParams.get('search')?.slice(0,80)||null,from=url.searchParams.get('from')||null,to=url.searchParams.get('to')||null;if(from&&!Number.isFinite(Date.parse(from))||to&&!Number.isFinite(Date.parse(to)))return [422,{error:'invalid_notification_date_filter'}];const history=await repo.listNotificationMetadata({accountId:principal.accountId,deviceId:params.deviceId,limit,cursor:url.searchParams.get('cursor'),packageName,search,from,to,requiredOwnerGrantVersion:env.OWNER_GRANT_VERSION??'owner-grant-v1',requiredConsentVersion:NOTIFICATION_DISCLOSURE_VERSION,requiredPrivacyNoticeVersion:env.DEVICE_PRIVACY_NOTICE_VERSION??'privacy-notice-v3',requiredAllowlistVersion:NOTIFICATION_DISCLOSURE_VERSION,approvedPackages:approvedNotificationPackages});return history?.authorized===false?[403,{error:'notification_capability_disabled'}]:[200,history];}),
 route('GET','/v1/owner/devices/:deviceId/location',async({principal,params,url})=>{requireRole(principal,['owner']);const d=await repo.findOwnedDevice({accountId:principal.accountId,deviceId:params.deviceId});if(!d)return [404,{error:'not_found'}];const limit=Math.min(100,Math.max(1,Number(url.searchParams.get('limit')??25)||25));return [200,await repo.listLocationSamples({accountId:principal.accountId,deviceId:params.deviceId,limit,cursor:url.searchParams.get('cursor')})];}),
 route('GET','/v1/owner/devices/:deviceId/files',async({principal,params,url})=>{requireRole(principal,['owner']);const d=await repo.findOwnedDevice({accountId:principal.accountId,deviceId:params.deviceId});if(!d)return [404,{error:'not_found'}];const limit=Math.min(100,Math.max(1,Number(url.searchParams.get('limit')??25)||25));return [200,await repo.listUserFiles({accountId:principal.accountId,deviceId:params.deviceId,limit,cursor:url.searchParams.get('cursor')})];}),
 route('GET','/v1/owner/devices/:deviceId/files/:fileId/download',async({principal,params})=>{requireRole(principal,['owner']);if(!objectStorage)return [503,{error:'storage_provider_not_configured'}];const file=await repo.findUserFileForOwner({accountId:principal.accountId,deviceId:params.deviceId,fileId:params.fileId});if(!file||file.deleted_at)return [404,{error:'not_found'}];const signed=await objectStorage.createSignedDownload({objectKey:file.object_key,objectVersionId:file.object_version_id,displayName:file.display_name,mimeType:file.mime_type,expiresIn:120});return [200,signed];}),
 route('DELETE','/v1/owner/devices/:deviceId/files/:fileId',async({principal,params})=>{requireRole(principal,['owner']);if(!objectStorage||typeof objectStorage.deleteObjectKey!=='function'||typeof objectStorage.deleteQuarantineObjects!=='function')return [503,{error:'storage_cleanup_not_configured'}];const file=await repo.findUserFileForOwner({accountId:principal.accountId,deviceId:params.deviceId,fileId:params.fileId});if(!file)return [404,{error:'not_found'}];if(file.deleted_at)return [204];if(!file.upload_url_expires_at)return [409,{error:'upload_url_expiry_unknown'}];if(Date.parse(file.upload_url_expires_at)+60000>Date.now())return [409,{error:'upload_url_still_valid'}];await objectStorage.deleteObjectKey({objectKey:file.object_key,uploadUrlExpiresAt:file.upload_url_expires_at});await objectStorage.deleteQuarantineObjects({objectKey:file.object_key,uploadUrlExpiresAt:file.upload_url_expires_at});const result=await repo.markUserFileDeletedAtomically({accountId:principal.accountId,deviceId:params.deviceId,fileId:params.fileId,objectVersionId:file.object_version_id,userId:principal.userId});return result.status==='deleted'?[204]:result.status==='upload_url_active'?[409,{error:'upload_url_still_valid'}]:result.status==='upload_url_expiry_unknown'?[409,{error:'upload_url_expiry_unknown'}]:result.status==='version_mismatch'?[409,{error:'object_version_mismatch'}]:result.status==='forbidden'?[403,{error:'forbidden'}]:[404,{error:'not_found'}];}),
 route('PUT','/v1/owner/devices/:deviceId/notification-apps',async({principal,params,data})=>{requireRole(principal,['owner']);if(!data||Object.keys(data).some(key=>!['packages','expectedVersion','grantVersion'].includes(key))||!Array.isArray(data.packages)||!Number.isSafeInteger(data.expectedVersion)||typeof data.grantVersion!=='string')throw Object.assign(new Error('Invalid notification allowlist update.'),{status:422,code:'invalid_allowlist_update'});const value=await updateNotificationAppAllowlist({principal,deviceId:params.deviceId,update:data,repository:repo,approvedPackages:approvedNotificationPackages});return value.status==='updated'?[200,notificationAllowlistResponse(value)]:value.status==='stale'?[409,{error:'stale'}]:value.status==='forbidden'?[403,{error:'forbidden'}]:[404,{error:'not_found'}];}),
 route('DELETE','/v1/owner/devices/:deviceId/notification-metadata',async({principal,params})=>{requireRole(principal,['owner']);const result=await repo.deleteNotificationHistoryAtomically({accountId:principal.accountId,deviceId:params.deviceId,userId:principal.userId});return result.status==='deleted'?[200,result]:result.status==='forbidden'?[403,{error:'forbidden'}]:[404,{error:'not_found'}];}),
];
const disabledProductRoutes = new Set([
  'POST /v1/enrollments',
  'POST /v1/enrollments/complete',
  'POST /v1/devices/me/events',
  'POST /v1/devices/me/location',
  'POST /v1/devices/me/files/intents',
  'POST /v1/devices/me/files/:fileId/complete',
  'GET /v1/owner/devices/:deviceId/events',
  'GET /v1/owner/devices/:deviceId/location',
  'GET /v1/owner/devices/:deviceId/files',
  'GET /v1/owner/devices/:deviceId/files/:fileId/download',
  'DELETE /v1/owner/devices/:deviceId/files/:fileId',
  'GET /v1/owner/data-requests/:requestId/export',
]);
return routes.filter((item) => !disabledProductRoutes.has(`${item.method} ${item.path}`));
}
function requireRole(principal,roles){if(!principal||principal.kind!=='user'||!roles.includes(principal.role))throw Object.assign(new Error('Forbidden.'),{status:403,code:'forbidden'});}
function compile(path){const names=[];const re=new RegExp('^'+path.split('/').map(s=>s.startsWith(':')?(names.push(s.slice(1)),'([^/]+)'):s.replace(/[.*+?^${}()|[\]\\]/g,'\\$&')).join('/')+'/?$');return {re,names};}
export function createApiServer({env=process.env,repository=null,storage=undefined,pushSender:pushSenderOverride=null}={}) {
const repo=repository??defaultRepo;
const pushSender=pushSenderOverride??createFirebasePushSender(env);
const objectStorage=storage===undefined?(()=>{try{return createObjectStorage(env);}catch{return null;}})():storage;
const allowedUploadOrigins=(env.ALLOWED_UPLOAD_ORIGINS??'').split(',').map((value)=>value.trim()).filter(Boolean);
const allowedUploadMimeTypes=(env.FILE_UPLOAD_ALLOWED_MIME_TYPES??'image/jpeg,image/png,image/webp,application/pdf,text/plain').split(',').map((value)=>value.trim().toLowerCase()).filter(Boolean);
const compiled=buildRoutes(repo,objectStorage,allowedUploadOrigins,allowedUploadMimeTypes,env,pushSender).map(r=>({...r,...compile(r.path)}));
return createServer(async(req,res)=>{
  const requestId=randomUUID();res.setHeader('x-request-id',requestId);res.setHeader('x-content-type-options','nosniff');res.setHeader('referrer-policy','no-referrer');
  try{
    const url=new URL(req.url,'http://localhost');
    if(req.method==='GET'){
      const staticFiles={'/':'landing.html','/index.html':'landing.html','/landing.css':'landing.css','/public-pages.css':'public-pages.css','/features':'features.html','/features/':'features.html','/help':'help.html','/help/':'help.html','/about':'about.html','/about/':'about.html','/dashboard':'index.html','/dashboard/':'index.html','/dashboard/index.html':'index.html','/app.js':'app.js','/styles.css':'styles.css','/src/dashboard-state.mjs':'src/dashboard-state.mjs','/src/dashboard-api.mjs':'src/dashboard-api.mjs','/src/dashboard-ui.mjs':'src/dashboard-ui.mjs','/src/dashboard-members.mjs':'src/dashboard-members.mjs','/src/global-pause.mjs':'src/global-pause.mjs','/src/device-health-grant.mjs':'src/device-health-grant.mjs','/src/device-metadata-history.mjs':'src/device-metadata-history.mjs','/src/notification-history-state.mjs':'src/notification-history-state.mjs','/src/asset-code-form.mjs':'src/asset-code-form.mjs'};
      const file=staticFiles[url.pathname];
      if(file){const content=await readFile(resolve(webRoot,file));const type=file.endsWith('.html')?'text/html; charset=utf-8':file.endsWith('.css')?'text/css; charset=utf-8':file.endsWith('.mjs')||file.endsWith('.js')?'text/javascript; charset=utf-8':'application/octet-stream';res.writeHead(200,{'content-type':type,'cache-control':file.endsWith('.html')?'no-store':'public, max-age=300','x-content-type-options':'nosniff','content-security-policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"});return res.end(content);}
    }
    if(req.method==='GET'&&url.pathname==='/healthz')return json(res,200,{status:'ok'});
    if(req.method==='GET'&&url.pathname==='/readyz'){
      try {
        const readinessPool=repo?.pool??getDatabasePool();
        const migrationTable=await readinessPool.query("SELECT to_regclass('devicecontrol.schema_migrations') IS NOT NULL AS migration_table_exists");
        if(!migrationTable.rows[0]?.migration_table_exists)return json(res,503,{status:'not_ready',error:'schema_migrations_pending'});
        const readiness=await readinessPool.query(`SELECT
          ${requiredSchemaRelationChecks}
          AND ${requiredSchemaMigrationChecks}
          AND to_regclass('devicecontrol.rate_limit_buckets_expiry_idx') IS NOT NULL
          AND to_regclass('devicecontrol.upload_intents_expiry_idx') IS NOT NULL
          AND to_regclass('devicecontrol.user_files_upload_url_expiry_idx') IS NOT NULL
          AND to_regclass('devicecontrol.data_requests_account_requested_idx') IS NOT NULL
          AND to_regclass('devicecontrol.location_samples_received_at_idx') IS NOT NULL
          AND to_regclass('devicecontrol.notification_metadata_received_at_idx') IS NOT NULL
          AND to_regclass('devicecontrol.notification_metadata_key_idx') IS NOT NULL
          AND to_regclass('devicecontrol.notification_metadata_package_time_idx') IS NOT NULL
          AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='devicecontrol' AND table_name='devices' AND column_name='privacy_notice_version')
          AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='devicecontrol' AND table_name='devices' AND column_name='privacy_notice_accepted_at')
          AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='devicecontrol' AND table_name='notification_metadata_events' AND column_name='app_label')
          AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='devicecontrol' AND table_name='notification_metadata_events' AND column_name='notification_key_hash')
          AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='devicecontrol' AND table_name='notification_metadata_events' AND column_name='status')
          AND to_regclass('devicecontrol.installed_app_snapshots_received_at_idx') IS NOT NULL
          AND to_regclass('devicecontrol.device_snapshots_received_at_idx') IS NOT NULL
          AND to_regclass('devicecontrol.device_events_received_at_idx') IS NOT NULL
          AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='devicecontrol' AND table_name='devices' AND column_name='android_version')
          AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='devicecontrol' AND table_name='device_snapshots' AND column_name='received_at')
          AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='devicecontrol' AND table_name='device_snapshots' AND column_name='manufacturer')
          AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='devicecontrol' AND table_name='device_snapshots' AND column_name='model')
          AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='devicecontrol' AND table_name='device_snapshots' AND column_name='android_version')
          AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='devicecontrol' AND table_name='device_snapshots' AND column_name='android_sdk')
          AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='devicecontrol' AND table_name='device_snapshots' AND column_name='app_version')
          AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='devicecontrol' AND table_name='devices' AND column_name='sync_interval_minutes')
          AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='devicecontrol' AND table_name='devices' AND column_name='sync_requested_at')
          AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='devicecontrol' AND table_name='accounts' AND column_name='deletion_requested_at')
          AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='devicecontrol' AND table_name='accounts' AND column_name='collection_paused_at')
          AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='devicecontrol' AND table_name='accounts' AND column_name='collection_pause_updated_at')
          AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='devicecontrol' AND table_name='accounts' AND column_name='collection_pause_version')
          AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='devicecontrol' AND table_name='accounts' AND column_name='collection_pause_actor_id')
          AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='devicecontrol' AND table_name='devices' AND column_name='asset_code')
          AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='devicecontrol' AND table_name='upload_intents' AND column_name='collection_pause_version')
          AND EXISTS(SELECT 1 FROM information_schema.columns WHERE table_schema='devicecontrol' AND table_name='user_files' AND column_name='upload_url_expires_at')
          AND EXISTS(SELECT 1 FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='devicecontrol' AND t.relname='data_request_jobs' AND c.conname='data_request_jobs_request_account_fk' AND c.convalidated)
          AND EXISTS(SELECT 1 FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='devicecontrol' AND t.relname='user_files' AND c.conname='user_files_device_account_fk' AND c.convalidated)
          AND EXISTS(SELECT 1 FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_namespace n ON n.oid=t.relnamespace WHERE n.nspname='devicecontrol' AND t.relname='data_request_jobs' AND c.conname='data_request_jobs_lease_state_ck' AND c.convalidated) AS schema_ready`);
        if(!readiness.rows[0]?.schema_ready)return json(res,503,{status:'not_ready',error:'schema_migrations_pending'});
        if(!publicPrivacyDisclosure(env).configured)return json(res,503,{status:'not_ready',error:'privacy_disclosure_not_configured'});
        if((env.DEVICE_PRIVACY_NOTICE_VERSION??CURRENT_DEVICE_PRIVACY_NOTICE_VERSION)!==CURRENT_DEVICE_PRIVACY_NOTICE_VERSION)
          return json(res,503,{status:'not_ready',error:'privacy_notice_version_unsupported'});
        if(!ownerAuthenticationConfigReady(env)||typeof repo?.isActiveAccountMember!=='function'||
          !await repo.isActiveAccountMember({accountId:env.OWNER_ACCOUNT_ID,userId:env.OWNER_USER_ID,role:'owner'}))
          return json(res,503,{status:'not_ready',error:'authentication_not_ready'});
        return json(res,200,{status:'ready'});
      } catch (error) {
        if(error?.code==='42P01'||error?.code==='42703')return json(res,503,{status:'not_ready',error:'schema_migrations_pending'});
        process.stderr.write('Readiness database check failed (' + safeDatabaseErrorLabel(error) + ')\n');
        return json(res,503,{status:'not_ready',error:'database_unavailable'});
      }
    }
    const match=compiled.map(r=>({r,m:r.re.exec(url.pathname)})).find(x=>x.m&&x.r.method===req.method);
    if(!match)return json(res,404,{error:'not_found',requestId});
    const principal=match.r.publicRoute?null:await authenticateRequest(req,repo,env);
    if(!match.r.publicRoute&&!principal)return json(res,401,{error:'unauthorized',requestId});
    const ip=req.socket.remoteAddress??'unknown';const rateLimitLimit=match.r.publicRoute?20:120;const limit=await consumeRateLimit({key:`${principal?.kind??'public'}:${principal?.accountId??principal?.deviceId??ip}:${req.method}:${url.pathname}:${ip}`,limit:rateLimitLimit,windowMs:60000},repo);res.setHeader('x-ratelimit-limit',String(rateLimitLimit));res.setHeader('x-ratelimit-remaining',String(limit.remaining));
    if(!limit.allowed){res.setHeader('retry-after',String(limit.retryAfterSeconds));return json(res,429,{error:'rate_limited',requestId});}
    const data=['GET','HEAD'].includes(req.method)?{}:await body(req);const params=Object.fromEntries(match.r.names.map((n,i)=>[n,decodeURIComponent(match.m[i+1])]));
    const result=await match.r.fn({principal,data,params,url,requestId,req,res});const [status=200,value]=result??[];
    if(status===204)return json(res,204);return json(res,status??200,value);
  }catch(error){const status=policyHttpStatus(error);const code=error.code??(error instanceof PolicyError?error.code:'internal_error');if(status>=500)process.stderr.write(requestId+' '+code+'\n');const payload={error:status>=500?'internal_error':code,requestId};if(env.NODE_ENV==='test')payload.detail=error.message;return json(res,status,payload);}
});}

export async function shutdownApiServer(server,{storage=null,closeDatabase=closeDatabasePool}={}) {
  try {
    if(server?.listening)await new Promise((resolve,reject)=>server.close((error)=>error?reject(error):resolve()));
  } finally {
    try { await storage?.close?.(); }
    finally { await closeDatabase(); }
  }
}

const entry=process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url);
if(entry){const port=Number(process.env.PORT??3000);if(!Number.isInteger(port)||port<1||port>65535)throw new Error('PORT must be an integer between 1 and 65535.');const host=(process.env.HOST??'0.0.0.0').trim()||'0.0.0.0';const storage=(()=>{try{return createObjectStorage(process.env);}catch{return null;}})();const server=createApiServer({storage});server.listen(port,host,()=>process.stdout.write(`Mobile Tracker API listening on ${port}\n`));let shuttingDown=false;const shutdown=()=>{if(shuttingDown)return;shuttingDown=true;shutdownApiServer(server,{storage}).then(()=>process.exit(0)).catch(()=>{process.exitCode=1;});};process.on('SIGINT',shutdown);process.on('SIGTERM',shutdown);}

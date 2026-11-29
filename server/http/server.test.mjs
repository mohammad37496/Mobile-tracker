import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { API_SCHEMA_REQUIRED_RELATIONS, createApiServer, policyHttpStatus, shutdownApiServer } from './server.mjs';
import { PolicyError } from '../core/capability-policy.mjs';
import { hashOwnerPassword, issueOwnerSession } from './owner-password-auth.mjs';
import { WORKER_SCHEMA_REQUIRED_RELATIONS, WORKER_SCHEMA_REQUIRED_MIGRATIONS } from '../worker/schema-readiness.mjs';
import { getMigrationManifest } from '../db/migrate.mjs';

const readinessMigrationManifest=await getMigrationManifest();
const readinessMigrationRows=readinessMigrationManifest.map(({version,checksum})=>({version,checksum}));

test('OpenAPI documents current device, heartbeat and browser-session responses and cookie issuer', async () => {
  const contract = (await readFile(new URL('../../contracts/openapi.yaml', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
  const serverSource = (await readFile(new URL('./server.mjs', import.meta.url), 'utf8')).replace(/\r\n/g, '\n');
  const operation = (path, method) => {
    const pathStart = contract.indexOf(`  ${path}:`);
    assert.notEqual(pathStart, -1, `missing OpenAPI path ${path}`);
    const nextPath = contract.indexOf('\n  /', pathStart + 1);
    const pathBlock = contract.slice(pathStart, nextPath === -1 ? contract.length : nextPath);
    const methodStart = pathBlock.indexOf(`    ${method}:`);
    assert.notEqual(methodStart, -1, `missing ${method} operation for ${path}`);
    const methodBlock = pathBlock.slice(methodStart);
    const nextMethod = methodBlock.slice(1).search(/\n    [a-z][^:\n]*:/);
    return methodBlock.slice(0, nextMethod === -1 ? undefined : nextMethod + 1);
  };

  assert.match(operation('/devices/me', 'get'), /'404':\s*\{ description: The authenticated device no longer exists \}/);
  assert.match(operation('/devices/me/heartbeat', 'post'), /'403':\s*\{ description: Account collection is paused, the current privacy notice has not been accepted, or device health is disabled \}/);
  assert.match(operation('/devices/me/heartbeat', 'post'), /'409':\s*\{ description: Heartbeat sequence is stale \}/);
  assert.match(operation('/devices/me/privacy-notice', 'get'), /requiredVersion/);
  assert.match(operation('/privacy-notice', 'get'), /before showing login/);
  assert.match(operation('/devices/me/privacy-notice', 'post'), /required: \[version, acceptedAt\]/);
  assert.match(operation('/auth/device/login', 'post'), /required: \[username, password, installationId, deviceInfo, privacyNoticeVersion, privacyNoticeAcceptedAt\]/);
  assert.match(operation('/devices/me/capabilities/{capability}/consent', 'put'), /Enabling requires a current device privacy notice receipt/);
  const consentOperation = operation('/devices/me/capabilities/{capability}/consent', 'put');
  assert.ok(consentOperation.includes("consentVersion: { type: string, minLength: 1, maxLength: 32, pattern: '.*\\S.*'"));
  assert.ok(consentOperation.includes("userActionAt: { type: string, format: date-time, pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}:\\d{2}\\.\\d{3}Z$'"));
  assert.match(operation('/devices/me/notification-apps', 'get'), /owner-selected notification source app allowlist/);
  assert.match(operation('/devices/me/notification-metadata', 'post'), /current privacy notice receipt, owner-grant disclosure version and notification-consent disclosure version are checked again inside the PostgreSQL transaction/);
  assert.match(operation('/devices/me/notification-metadata', 'post'), /stale versions return notification_capability_disabled/);
  assert.match(operation('/auth/login', 'post'), /New member login is blocked after an account deletion request/);
  assert.match(operation('/auth/session', 'get'), /pending account-deletion request/);
  assert.match(operation('/owner/devices/{deviceId}/capabilities', 'get'), /accountPaused/);
  assert.match(contract, /deviceInfo: \{ \$ref: '#\/components\/schemas\/DeviceInfo' \}/);
  assert.match(contract, /enum: \[device_health, selected_notification_metadata\]/);
  for (const disabledPath of ['/devices/me/location', '/devices/me/files/intents', '/devices/me/installed-apps', '/owner/devices/{deviceId}/location', '/owner/devices/{deviceId}/files']) {
    assert.doesNotMatch(contract, new RegExp(`^  ${disabledPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}:`, 'm'), `${disabledPath} must not be documented as an active API`);
  }
  assert.match(operation('/owner/devices/{deviceId}/battery-history', 'get'), /manufacturer: \{ type: \[string, 'null'\], maxLength: 80 \}/);
  assert.match(operation('/owner/devices/{deviceId}/battery-history', 'get'), /androidSdk: \{ type: \[integer, 'null'\], minimum: 26, maximum: 100 \}/);
  assert.match(operation('/owner/devices/{deviceId}/battery-history', 'get'), /maximum: 3000/);
  assert.match(operation('/owner/devices/{deviceId}/sync-settings', 'put'), /enum: \[15, 30, 60\]/);
  assert.match(operation('/owner/devices/{deviceId}/sync-now', 'post'), /Firebase data-only sync command/);
  assert.match(operation('/devices/me/push-token', 'post'), /AES-256-GCM encrypted/);
  assert.match(operation('/auth/login', 'post'), /active admin\/reader membership credential scoped to OWNER_ACCOUNT_ID/);
  assert.match(operation('/auth/login', 'post'), /enum: \[owner, admin, reader\]/);
  assert.match(operation('/owner/members', 'get'), /last five minutes/);
  assert.match(operation('/owner/members', 'post'), /scrypt hash/);
  assert.match(operation('/owner/members', 'post'), /'200':[\s\S]*AccountMemberWriteResult/);
  assert.match(operation('/owner/members', 'post'), /'201':[\s\S]*AccountMemberWriteResult/);
  assert.match(contract, /AccountMemberWriteResult:[\s\S]*required: \[userId, role, username, createdAt, updatedAt\]/);
  assert.match(operation('/owner/members/{userId}', 'delete'), /reject all previously issued JWT sessions/);
  assert.match(operation('/owner/devices/{deviceId}/notification-apps', 'get'), /NotificationAppAllowlist/);
  assert.match(operation('/owner/devices/{deviceId}/notification-apps', 'put'), /maxItems: 20/);
  assert.match(operation('/owner/devices/{deviceId}/notification-apps', 'put'), /NotificationAppAllowlist/);
  assert.match(operation('/owner/devices/{deviceId}/notification-metadata', 'get'), /NotificationMetadataPage/);
  assert.match(operation('/owner/devices/{deviceId}/notification-metadata', 'get'), /Reads fail closed unless[\s\S]*Android notification access is granted/);
  assert.match(operation('/owner/devices/{deviceId}/notification-metadata', 'get'), /'403':[\s\S]*selected notification metadata is not currently authorized/);
  assert.match(operation('/owner/devices/{deviceId}/notification-metadata', 'delete'), /NotificationHistoryDeletion/);
  assert.match(contract, /NotificationMetadataRecord:[\s\S]*receivedAt:[\s\S]*removedAt:/);
  assert.match(operation('/devices/me/capabilities', 'get'), /syncRequestedAt/);
  assert.match(operation('/owner/security-events', 'get'), /last 90 days/);
  assert.match(operation('/owner/devices/{deviceId}/battery-history', 'get'), /Owner, admin or reader role required/);
  assert.match(operation('/auth/session', 'get'), /'429':\s*\{ \$ref: '#\/components\/responses\/RateLimited' \}/);

  const disabledBlock = serverSource.match(/const disabledProductRoutes\s*=\s*new Set\(\[([\s\S]*?)\]\);/)?.[1];
  assert.ok(disabledBlock, 'missing explicit disabled product route list');
  const disabledRoutes = new Set([...disabledBlock.matchAll(/'([A-Z]+ \/v1[^']+)'/g)].map((match) => match[1]));
  const registeredRoutes = [...serverSource.matchAll(/route\('([A-Z]+)'\s*,\s*'(\/v1[^']+)'/g)];
  assert.ok(registeredRoutes.length > 0, 'no product API routes found');
  for (const [, method, routePath] of registeredRoutes) {
    if (disabledRoutes.has(`${method} ${routePath}`)) continue;
    const openApiPath = routePath.slice(3).replace(/:([A-Za-z][A-Za-z0-9_]*)/g, '{$1}');
    assert.doesNotThrow(() => operation(openApiPath, method.toLowerCase()), `active route ${method} ${routePath} must be documented`);
  }

  const cookieScheme = contract.match(/    sessionCookie:\n([\s\S]*?)(?=    csrfToken:)/)?.[1];
  assert.ok(cookieScheme, 'missing sessionCookie security scheme');
  assert.match(cookieScheme, /name: dc_session/);
  assert.match(cookieScheme, /issued directly by the Mobile Tracker API password-login endpoint/);
  assert.doesNotMatch(cookieScheme, /identity gateway|external gateway/);
});

test('health endpoint is available without exposing database identity or secrets',async()=>{
  const server=createApiServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const address=server.address();
    const response=await fetch(`http://127.0.0.1:${address.port}/healthz`);
    assert.equal(response.status,200);
    assert.deepEqual(await response.json(),{status:'ok'});
    assert.equal(response.headers.get('cache-control'),'no-store');
  }finally{await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});

test('public privacy notice version endpoint is available before device authentication and honors configuration',async()=>{
  const disclosureEnv={DEVICE_PRIVACY_CONTROLLER_NAME:'Example Company',DEVICE_PRIVACY_CONTACT:'privacy@example.invalid',DEVICE_DATA_PROCESSOR_NAME:'Example Processor',DEVICE_DATA_REGION:'Iran',DEVICE_BACKUP_RETENTION:'30 days',DEVICE_AUDIT_RETENTION:'90 days'};
  const server=createApiServer({env:{...disclosureEnv,DEVICE_PRIVACY_NOTICE_VERSION:'privacy-notice-v3',DEVICE_NOTIFICATION_APPROVED_PACKAGES:'com.example.workportal,com.whatsapp,invalid'},repository:{consumeAtomically:async()=>({allowed:true,remaining:19,retryAfterSeconds:60})}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const response=await fetch(`http://127.0.0.1:${server.address().port}/v1/privacy-notice`);
    assert.equal(response.status,200);
    assert.deepEqual(await response.json(),{requiredVersion:'privacy-notice-v3',disclosure:{controllerName:'Example Company',privacyContact:'privacy@example.invalid',dataProcessorName:'Example Processor',dataRegion:'Iran',backupRetention:'30 days',auditRetention:'90 days',configured:true},approvedNotificationPackages:['com.example.workportal']});
    assert.equal(response.headers.get('cache-control'),'no-store');
  }finally{await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
test('readiness requires the latest schema migration while liveness stays independent',async()=>{
  const server=createApiServer({repository:{pool:{query:async()=>({rows:[{migration_table_exists:false}]})}}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const base=`http://127.0.0.1:${server.address().port}`;
    assert.equal((await fetch(base+'/healthz')).status,200);
    const ready=await fetch(base+'/readyz');
    assert.equal(ready.status,503);
    assert.equal((await ready.json()).error,'schema_migrations_pending');
  }finally{await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
test('readiness classifies an incomplete PostgreSQL schema as migrations pending',async()=>{
  let calls=0;
  const repository={pool:{query:async()=>{
    calls++;
    if(calls===1)return {rows:[{migration_table_exists:true}]};
    if(calls===2)return {rows:readinessMigrationRows};
    throw Object.assign(new Error('missing relation'),{code:'42P01'});
  }}};
  const server=createApiServer({repository});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const response=await fetch(`http://127.0.0.1:${server.address().port}/readyz`);
    assert.equal(response.status,503);
    assert.deepEqual(await response.json(),{status:'not_ready',error:'schema_migrations_pending'});
  }finally{await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
test('readiness rejects an obsolete privacy notice version even when schema and disclosure are ready',async()=>{
  const accountId='123e4567-e89b-42d3-a456-426614174001';
  const repository={
    pool:{query:async(sql)=>sql.includes('migration_table_exists')
      ?{rows:[{migration_table_exists:true}]}
      :sql.includes('SELECT version, checksum FROM devicecontrol.schema_migrations')
        ?{rows:readinessMigrationRows}
        :{rows:[{schema_ready:true}]}},
    isActiveAccountMember:async()=>true,
  };
  const env={
    NODE_ENV:'test',DEVICE_PRIVACY_NOTICE_VERSION:'privacy-notice-v2',
    DEVICE_CONSENT_VERSION:'device-consent-v1',OWNER_GRANT_VERSION:'owner-grant-v1',
    DEVICE_PRIVACY_CONTROLLER_NAME:'Example Company',DEVICE_PRIVACY_CONTACT:'privacy@example.invalid',
    DEVICE_DATA_PROCESSOR_NAME:'Example Processor',DEVICE_DATA_REGION:'Iran',
    DEVICE_BACKUP_RETENTION:'30 days',DEVICE_AUDIT_RETENTION:'90 days',
    OWNER_USERNAME:'private-owner',OWNER_USER_ID:'owner-1',OWNER_ACCOUNT_ID:accountId,
    OWNER_PASSWORD_HASH:hashOwnerPassword('test-password'),
    AUTH_JWT_SECRET:'test-owner-jwt-secret-with-at-least-thirty-two-characters',
    AUTH_JWT_ISSUER:'issuer',AUTH_JWT_AUDIENCE:'api',
  };
  const server=createApiServer({repository,env});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const response=await fetch(`http://127.0.0.1:${server.address().port}/readyz`);
    assert.equal(response.status,503);
    assert.deepEqual(await response.json(),{status:'not_ready',error:'privacy_notice_version_unsupported'});
  }finally{await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
test('API readiness fails closed for each API-required relation, missing migration version and checksum drift',async()=>{
  assert.equal(WORKER_SCHEMA_REQUIRED_RELATIONS.length,25);
  assert.equal(new Set(WORKER_SCHEMA_REQUIRED_RELATIONS).size,25);
  assert.equal(API_SCHEMA_REQUIRED_RELATIONS.length,26);
  assert.equal(new Set(API_SCHEMA_REQUIRED_RELATIONS).size,26);
  assert.ok(API_SCHEMA_REQUIRED_RELATIONS.includes('devicecontrol.device_push_tokens'));
  const missingChecks=[
    ...API_SCHEMA_REQUIRED_RELATIONS.map((relation)=>({label:relation,sql:`to_regclass('${relation}') IS NOT NULL`})),
    {label:'devicecontrol.devices.asset_code',sql:"table_schema='devicecontrol' AND table_name='devices' AND column_name='asset_code'"},
  ];
  let missingCheck=null;
  let missingMigration=null;
  let checksumMismatch=false;
  let queryCount=0;
  const repository={pool:{query:async(sql)=>{
    queryCount+=1;
    if(queryCount===1)return {rows:[{migration_table_exists:true}]};
    if(sql.includes('SELECT version, checksum FROM devicecontrol.schema_migrations'))return {rows:readinessMigrationRows
      .filter((row)=>row.version!==missingMigration)
      .map((row)=>checksumMismatch&&row.version===WORKER_SCHEMA_REQUIRED_MIGRATIONS[0]?{...row,checksum:'0'.repeat(64)}:row)};
    assert.ok(missingChecks.every(({sql:check})=>sql.includes(check)), 'API readiness SQL must cover the exact API relation inventory and asset-code column');
    return {rows:[{schema_ready:!missingCheck || !sql.includes(missingCheck.sql)}]};
  }}};
  const server=createApiServer({repository});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const base=`http://127.0.0.1:${server.address().port}`;
    for(const check of missingChecks){
      missingCheck=check;
      missingMigration=null;
      checksumMismatch=false;
      queryCount=0;
      const response=await fetch(base+'/readyz');
      assert.equal(response.status,503,`/readyz must fail when ${check.label} is missing`);
      assert.deepEqual(await response.json(),{status:'not_ready',error:'schema_migrations_pending'});
    }
    for(const migration of WORKER_SCHEMA_REQUIRED_MIGRATIONS){
      missingCheck=null;missingMigration=migration;checksumMismatch=false;queryCount=0;
      const response=await fetch(base+'/readyz');
      assert.equal(response.status,503,`/readyz must fail when ${migration} is missing from the ledger`);
      assert.deepEqual(await response.json(),{status:'not_ready',error:'schema_migrations_pending'});
    }
    missingCheck=null;missingMigration=null;checksumMismatch=true;queryCount=0;
    const drift=await fetch(base+'/readyz');
    assert.equal(drift.status,503,'/readyz must fail when an applied migration checksum differs from source');
    assert.deepEqual(await drift.json(),{status:'not_ready',error:'schema_migrations_pending'});
  }finally{await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
test('readiness requires valid private owner authentication config and an active configured owner membership',async()=>{
  const accountId='123e4567-e89b-42d3-a456-426614174001';
  const validEnv={NODE_ENV:'production',OWNER_USERNAME:'private-owner',OWNER_USER_ID:'owner-1',OWNER_ACCOUNT_ID:accountId,
    OWNER_PASSWORD_HASH:hashOwnerPassword('correct horse battery staple'),AUTH_JWT_SECRET:'test-owner-jwt-secret-with-at-least-thirty-two-characters',
    AUTH_JWT_ISSUER:'mobile-tracker',AUTH_JWT_AUDIENCE:'mobile-tracker-api',AUTH_JWT_MAX_TTL_SECONDS:'900',WEB_ORIGIN:'https://tracker.example.com',
    DEVICE_PRIVACY_CONTROLLER_NAME:'Example Company',DEVICE_PRIVACY_CONTACT:'privacy@example.invalid',DEVICE_DATA_PROCESSOR_NAME:'Example Processor',
    DEVICE_DATA_REGION:'Iran',DEVICE_BACKUP_RETENTION:'30 days',DEVICE_AUDIT_RETENTION:'90 days'};
  const start=async(env,membershipActive)=>{
    let queryCount=0;
    const repository={pool:{query:async(sql)=>{
      queryCount++;
      if(queryCount===1)return {rows:[{migration_table_exists:true}]};
      if(queryCount===2)return {rows:readinessMigrationRows};
      return {rows:[{schema_ready:true}]};
    }},isActiveAccountMember:async(input)=>{
      assert.deepEqual(input,{accountId:env.OWNER_ACCOUNT_ID,userId:env.OWNER_USER_ID,role:'owner'});
      return membershipActive;
    }};
    const server=createApiServer({repository,env});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
    return {server,base:`http://127.0.0.1:${server.address().port}`};
  };

  const configured=await start(validEnv,true);
  try{
    const ready=await fetch(configured.base+'/readyz');
    assert.equal(ready.status,200);assert.deepEqual(await ready.json(),{status:'ready'});
  }finally{await new Promise((resolve,reject)=>configured.server.close(error=>error?reject(error):resolve()));}

  for(const [name,env,membershipActive] of [
    ['missing owner configuration',{...validEnv,OWNER_USERNAME:undefined},true],
    ['malformed owner password hash',{...validEnv,OWNER_PASSWORD_HASH:'scrypt$invalid'},true],
    ['invalid JWT signing secret',{...validEnv,AUTH_JWT_SECRET:'short'},true],
    ['missing production HTTPS origin',{...validEnv,WEB_ORIGIN:'http://tracker.example.com'},true],
    ['empty device consent disclosure version',{...validEnv,DEVICE_CONSENT_VERSION:''},true],
    ['empty device privacy notice version',{...validEnv,DEVICE_PRIVACY_NOTICE_VERSION:''},true],
    ['empty owner grant disclosure version',{...validEnv,OWNER_GRANT_VERSION:''},true],
    ['inactive or mismatched configured owner membership',validEnv,false],
  ]){
    const instance=await start(env,membershipActive);
    try{
      const live=await fetch(instance.base+'/healthz');
      assert.equal(live.status,200,`${name}: liveness must remain independent`);
      assert.deepEqual(await live.json(),{status:'ok'});
      const ready=await fetch(instance.base+'/readyz');
      assert.equal(ready.status,503,name);
      const payload=await ready.text();
      assert.deepEqual(JSON.parse(payload),{status:'not_ready',error:name==='empty device privacy notice version'?'privacy_notice_version_unsupported':'authentication_not_ready'},name);
      assert.doesNotMatch(payload,/private-owner|owner-1|123e4567|scrypt|jwt-secret|tracker\.example/);
    }finally{await new Promise((resolve,reject)=>instance.server.close(error=>error?reject(error):resolve()));}
  }
});
test('policy errors map to documented HTTP semantics including file-size 413',()=>{
  assert.equal(policyHttpStatus(new PolicyError('invalid_refresh_token','invalid')),401);
  assert.equal(policyHttpStatus(new PolicyError('refresh_replay','replay')),409);
  assert.equal(policyHttpStatus(new PolicyError('owner_grant_missing','grant')),403);
  assert.equal(policyHttpStatus(new PolicyError('privacy_notice_required','notice')),403);
  assert.equal(policyHttpStatus(new PolicyError('file_size_not_allowed','large')),413);
  assert.equal(policyHttpStatus(new PolicyError('invalid_file_digest','digest')),422);
  assert.equal(policyHttpStatus(new PolicyError('storage_repository_required','missing')),503);
  assert.equal(policyHttpStatus(Object.assign(new Error('DATABASE_URL is required.'),{code:'database_configuration_missing'})),503);
  assert.equal(policyHttpStatus(Object.assign(new Error('connect failed'),{code:'ECONNREFUSED'})),503);
  assert.equal(policyHttpStatus(Object.assign(new Error('connection exception'),{code:'08006'})),503);
  assert.equal(policyHttpStatus(Object.assign(new Error('constraint violation'),{code:'23505'})),500);
  assert.equal(policyHttpStatus(new Error('unexpected')),500);
});
test('unknown API routes fail closed',async()=>{
  const server=createApiServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const response=await fetch(`http://127.0.0.1:${server.address().port}/v1/not-a-route`);
    assert.equal(response.status,404);
    assert.equal((await response.json()).error,'not_found');
  }finally{await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
test('out-of-scope legacy collection and file routes are not registered by the product API',async()=>{
  const server=createApiServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const base=`http://127.0.0.1:${server.address().port}`;
    const routes=[
      ['POST','/v1/enrollments'],['POST','/v1/enrollments/complete'],
      ['POST','/v1/devices/me/events'],['POST','/v1/devices/me/location'],
      ['POST','/v1/devices/me/files/intents'],['POST','/v1/devices/me/files/123e4567-e89b-42d3-a456-426614174000/complete'],
      ['POST','/v1/devices/me/installed-apps'],
      ['GET','/v1/owner/devices/123e4567-e89b-42d3-a456-426614174000/installed-apps'],
      ['GET','/v1/owner/devices/123e4567-e89b-42d3-a456-426614174000/events'],
      ['GET','/v1/owner/devices/123e4567-e89b-42d3-a456-426614174000/location'],
      ['GET','/v1/owner/devices/123e4567-e89b-42d3-a456-426614174000/files'],
      ['GET','/v1/owner/devices/123e4567-e89b-42d3-a456-426614174000/files/123e4567-e89b-42d3-a456-426614174001/download'],
      ['DELETE','/v1/owner/devices/123e4567-e89b-42d3-a456-426614174000/files/123e4567-e89b-42d3-a456-426614174001'],
      ['GET','/v1/owner/data-requests/123e4567-e89b-42d3-a456-426614174001/export'],
    ];
    for(const [method,path] of routes){
      const response=await fetch(base+path,{method,headers:{'content-type':'application/json'},body:['GET','HEAD'].includes(method)?undefined:'{}'});
      assert.equal(response.status,404,`${method} ${path} must not be registered`);
    }
  }finally{await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
test('current notification metadata routes remain registered and require device authentication',async()=>{
  const server=createApiServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const base=`http://127.0.0.1:${server.address().port}`;
    for(const [method,path] of [['GET','/v1/devices/me/notification-apps'],['POST','/v1/devices/me/notification-metadata']]){
      const response=await fetch(base+path,{method,headers:{'content-type':'application/json'},body:method==='POST'?'{}':undefined});
      assert.equal(response.status,401,`${method} ${path} remains an authenticated route`);
    }
  }finally{await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
test('owner cannot grant an out-of-scope capability through the direct API',async()=>{
  const secret='test-owner-jwt-secret-with-at-least-thirty-two-characters';
  const accountId='123e4567-e89b-42d3-a456-426614174001';
  const env={NODE_ENV:'test',AUTH_JWT_SECRET:secret,AUTH_JWT_ISSUER:'issuer',AUTH_JWT_AUDIENCE:'api'};
  const repository={isActiveAccountMember:async()=>true,consumeAtomically:async()=>({allowed:true,remaining:9,retryAfterSeconds:60})};
  const server=createApiServer({repository,env});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const token=issueOwnerSession({userId:'owner-1',accountId,secret,issuer:'issuer',audience:'api'});
    const response=await fetch(`http://127.0.0.1:${server.address().port}/v1/owner/devices/123e4567-e89b-42d3-a456-426614174000/capabilities/location`,{
      method:'PUT',headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},
      body:JSON.stringify({enabled:true,expectedVersion:0,grantVersion:'owner-grant-v1'}),
    });
    assert.equal(response.status,404);
    const payload=await response.json();
    assert.equal(payload.error,'not_found');
  }finally{await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
test('public landing page links to the private dashboard without exposing device data',async()=>{
  const server=createApiServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const response=await fetch(`http://127.0.0.1:${server.address().port}/`);
    const html=await response.text();
    assert.equal(response.status,200);
    assert.match(html,/مدیریت امن و شفاف ناوگان موبایل/);
    assert.match(html,/Mobile Tracker/);
    assert.match(html,/href="\/dashboard"/);
    assert.doesNotMatch(html,/demo-01|Pixel 8 Pro|SMS\/MMS|ضبط تماس/);
    assert.match(response.headers.get('content-security-policy'),/frame-ancestors 'none'/);
    const dashboard=await fetch(`http://127.0.0.1:${server.address().port}/dashboard`);
    assert.equal(dashboard.status,200);
    assert.match(await dashboard.text(),/name="mobiletracker-api"/);
  }finally{await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
test('same-origin dashboard serves its application and both public and private stylesheets',async()=>{
  const server=createApiServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const response=await fetch(`http://127.0.0.1:${server.address().port}/app.js`);
    assert.equal(response.status,200);
    assert.match(response.headers.get('content-type'),/javascript/);
    assert.match(await response.text(),/auth\/login/);
    const stylesheet=await fetch(`http://127.0.0.1:${server.address().port}/styles.css`);
    assert.equal(stylesheet.status,200);
    assert.match(stylesheet.headers.get('content-type'),/text\/css/);
    assert.match(await stylesheet.text(),/login-shell/);
    const landingStylesheet=await fetch(`http://127.0.0.1:${server.address().port}/landing.css`);
    assert.equal(landingStylesheet.status,200);
    assert.match(landingStylesheet.headers.get('content-type'),/text\/css/);
    assert.match(await landingStylesheet.text(),/\.hero-grid/);
  }finally{await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
test('public features, setup guide and about pages are served as Persian RTL product pages',async()=>{
  const server=createApiServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const base=`http://127.0.0.1:${server.address().port}`;
    for(const [path,title] of [['/features','قابلیت‌های در دسترس'],['/help','مراحل راه‌اندازی'],['/about','هدف محصول']]){
      const response=await fetch(base+path);
      assert.equal(response.status,200,`${path} must be served`);
      const html=await response.text();
      assert.match(html,/<html lang="fa" dir="rtl">/);
      assert.match(html,new RegExp(title));
      assert.match(html,/href="\/dashboard"/);
      assert.match(html,/href="\/help"/);
    }
    const styles=await fetch(base+'/public-pages.css');
    assert.equal(styles.status,200);
    assert.match(styles.headers.get('content-type'),/text\/css/);
    assert.match(await styles.text(),/\.content-hero/);
  }finally{await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});
test('parameterized owner routes match and require authentication',async()=>{
  const server=createApiServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const response=await fetch(`http://127.0.0.1:${server.address().port}/v1/owner/devices/123e4567-e89b-42d3-a456-426614174000/capabilities`);
    assert.equal(response.status,401);
  }finally{await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});

test('security audit endpoint is registered and requires an authenticated account member',async()=>{
  const server=createApiServer();
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const response=await fetch(`http://127.0.0.1:${server.address().port}/v1/owner/security-events?limit=50`);
    assert.equal(response.status,401);
    assert.equal((await response.json()).error,'unauthorized');
  }finally{await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});

test('API graceful shutdown closes storage and database after the listener', async () => {
  const calls = [];
  const server = createApiServer({ storage: null });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  await shutdownApiServer(server, { storage: { async close() { calls.push('storage'); } }, async closeDatabase() { calls.push('database'); } });
  assert.deepEqual(calls, ['storage', 'database']);
  assert.equal(server.listening, false);
});

test('configured owner login issues a CSRF-protected browser session and logout clears both cookies',async()=>{
  const secret='test-owner-jwt-secret-with-at-least-thirty-two-characters';
  const accountId='123e4567-e89b-42d3-a456-426614174001';
  const env={NODE_ENV:'test',OWNER_USERNAME:'private-owner',OWNER_USER_ID:'owner-1',OWNER_ACCOUNT_ID:accountId,OWNER_PASSWORD_HASH:hashOwnerPassword('correct horse battery staple'),AUTH_JWT_SECRET:secret,AUTH_JWT_ISSUER:'issuer',AUTH_JWT_AUDIENCE:'api'};
  const repository={pool:{query:async()=>({rows:[{schema_ready:false}]})},isActiveAccountMember:async({accountId:requested,userId,role})=>requested===accountId&&userId==='owner-1'&&role==='owner',findAccountMemberCredential:async()=>null,consumeAtomically:async()=>({allowed:true,remaining:9,retryAfterSeconds:60})};
  const server=createApiServer({repository,env});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const base=`http://127.0.0.1:${server.address().port}/v1`;
    const denied=await fetch(base+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'private-owner',password:'incorrect password'})});
    assert.equal(denied.status,401);assert.deepEqual(await denied.json(),{error:'invalid_credentials'});
    const login=await fetch(base+'/auth/login',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({username:'private-owner',password:'correct horse battery staple'})});
    assert.equal(login.status,200);const payload=await login.json();assert.equal(payload.role,'owner');assert.ok(payload.csrfToken);
    const setCookies=login.headers.getSetCookie();assert.equal(setCookies.length,2);assert.match(setCookies[0],/HttpOnly/);assert.match(setCookies[0],/SameSite=Strict/);assert.doesNotMatch(setCookies[1],/HttpOnly/);
    const cookie=setCookies.map(value=>value.split(';')[0]).join('; ');
    const session=await fetch(base+'/auth/session',{headers:{cookie}});assert.equal(session.status,200);assert.deepEqual(await session.json(),{authenticated:true,role:'owner'});
    const logout=await fetch(base+'/auth/logout',{method:'POST',headers:{cookie,'x-csrf-token':payload.csrfToken}});assert.equal(logout.status,204);assert.ok(logout.headers.getSetCookie().every(value=>/Max-Age=0/.test(value)));
    const noSession=await fetch(base+'/auth/session',{headers:{cookie:logout.headers.getSetCookie().map(value=>value.split(';')[0]).join('; ')}});assert.equal(noSession.status,401);
  }finally{await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});

test('Android password login atomically enrolls under the configured owner account and returns rotating credentials',async()=>{
  const accountId='123e4567-e89b-42d3-a456-426614174001';
  const env={NODE_ENV:'test',OWNER_USERNAME:'private-owner',OWNER_USER_ID:'owner-1',OWNER_ACCOUNT_ID:accountId,OWNER_PASSWORD_HASH:hashOwnerPassword('correct horse battery staple'),DEVICE_PRIVACY_NOTICE_VERSION:'privacy-notice-v2'};
  let enrollment;
  const repository={pool:{query:async()=>({rows:[{schema_ready:false}]})},isActiveAccountMember:async()=>true,consumeAtomically:async()=>({allowed:true,remaining:9,retryAfterSeconds:60}),enrollPasswordAuthenticatedDeviceAtomically:async(input)=>{enrollment=input;return {status:'enrolled',deviceId:'device-1'};}};
  const server=createApiServer({repository,env});await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
  try{
    const url=`http://127.0.0.1:${server.address().port}/v1/auth/device/login`;
    const loginData={username:'private-owner',password:'correct horse battery staple',installationId:'123e4567-e89b-42d3-a456-426614174000',deviceInfo:{manufacturer:'Google',model:'Pixel',androidVersion:'15',androidSdk:35,appVersion:'1.0.0'}};
    const missingNotice=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(loginData)});
    assert.equal(missingNotice.status,422);
    assert.equal((await missingNotice.json()).error,'invalid_privacy_notice_receipt');
    const response=await fetch(url,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({...loginData,privacyNoticeVersion:'privacy-notice-v2',privacyNoticeAcceptedAt:new Date().toISOString()})});
    assert.equal(response.status,201);const credentials=await response.json();assert.equal(credentials.deviceId,'device-1');assert.equal(credentials.accessToken.length,43);assert.equal(credentials.refreshToken.length,43);
    assert.equal(enrollment.accountId,accountId);assert.equal(enrollment.userId,'owner-1');assert.notEqual(enrollment.credential.accessTokenHash,credentials.accessToken);assert.equal(enrollment.credential.refreshTokenHash.length,64);
    assert.equal(enrollment.privacyNoticeVersion,'privacy-notice-v2');
    assert.equal(enrollment.requiredPrivacyNoticeVersion,'privacy-notice-v2');
  }finally{await new Promise((resolve,reject)=>server.close(error=>error?reject(error):resolve()));}
});

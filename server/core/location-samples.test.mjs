import test from 'node:test';
import assert from 'node:assert/strict';
import { ingestLocationSample } from './location-samples.mjs';

const principal={kind:'device',status:'active',accountId:'a',deviceId:'d'};
const sample={eventId:'123e4567-e89b-42d3-a456-426614174000',sequence:1,latitude:35.7,longitude:51.4,accuracyMeters:20,observedAt:new Date(1_000_000).toISOString()};
test('location ingestion requires both independent grants and OS permission',async()=>{
  const repository={getCapabilityGate:async()=>({deviceStatus:'active',ownerGrantEnabled:true,deviceConsentEnabled:true,reportedOsPermissionState:'granted',grantVersion:1,consentVersion:'v1'}),ingestLocationSampleAtomically:async value=>value};
  const result=await ingestLocationSample({principal,sample,repository,now:1_000_000});assert.equal(result.sample.latitude,35.7);
  await assert.rejects(()=>ingestLocationSample({principal,sample,repository:{...repository,getCapabilityGate:async()=>({deviceStatus:'active',ownerGrantEnabled:false,deviceConsentEnabled:true,reportedOsPermissionState:'granted'})},now:1_000_000}),/required/);
});
test('location payload rejects invalid coordinates, extra fields and stale timestamps',async()=>{
  const repository={getCapabilityGate:async()=>({deviceStatus:'active',ownerGrantEnabled:true,deviceConsentEnabled:true,reportedOsPermissionState:'granted',grantVersion:1,consentVersion:'v1'}),ingestLocationSampleAtomically:async value=>value};
  await assert.rejects(()=>ingestLocationSample({principal,sample:{...sample,latitude:91},repository,now:1_000_000}),/invalid/);
  await assert.rejects(()=>ingestLocationSample({principal,sample:{...sample,notificationText:'secret'},repository,now:1_000_000}),/invalid/);
  await assert.rejects(()=>ingestLocationSample({principal,sample:{...sample,observedAt:new Date(0).toISOString()},repository,now:10*24*60*60*1000}),/outside/);
});

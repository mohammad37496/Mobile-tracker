import { randomUUID } from 'node:crypto';
import { canIngestCapabilityData, PolicyError } from './capability-policy.mjs';

const UUID=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export async function ingestLocationSample({principal,sample,repository,now=Date.now()}){
  if(!principal||principal.kind!=='device'||principal.status!=='active'||!principal.accountId||!principal.deviceId)throw new PolicyError('device_auth_required','An active authenticated device is required.');
  if(!repository||typeof repository.getCapabilityGate!=='function'||typeof repository.ingestLocationSampleAtomically!=='function')throw new PolicyError('location_repository_required','Atomic location persistence is unavailable.');
  if(!sample||Object.keys(sample).some(k=>!['eventId','sequence','latitude','longitude','accuracyMeters','observedAt'].includes(k))||!UUID.test(sample.eventId??'')||!Number.isSafeInteger(sample.sequence)||sample.sequence<1||!Number.isFinite(sample.latitude)||sample.latitude < -90||sample.latitude>90||!Number.isFinite(sample.longitude)||sample.longitude < -180||sample.longitude>180||!Number.isFinite(sample.accuracyMeters)||sample.accuracyMeters<0||sample.accuracyMeters>100000)throw new PolicyError('invalid_location_sample','Location sample fields are invalid.');
  const observed=Date.parse(sample.observedAt);if(!Number.isFinite(observed)||observed<now-24*60*60*1000||observed>now+5*60*1000)throw new PolicyError('invalid_location_time','Location timestamp is outside the accepted window.');
  const gate=await repository.getCapabilityGate({accountId:principal.accountId,deviceId:principal.deviceId,capability:'location'});
  if(gate?.accountPaused===true)throw new PolicyError('account_collection_paused','Account-wide collection is paused.');
  if(!canIngestCapabilityData({capability:'location',deviceStatus:gate?.deviceStatus,ownerGrantEnabled:gate?.ownerGrantEnabled,deviceConsentEnabled:gate?.deviceConsentEnabled,reportedOsPermissionState:gate?.reportedOsPermissionState}))throw new PolicyError('location_disabled','Owner grant, device consent and Android location permission are required.');
  return repository.ingestLocationSampleAtomically({accountId:principal.accountId,deviceId:principal.deviceId,sample:{...sample,eventId:sample.eventId.toLowerCase(),observedAt:new Date(observed).toISOString()},expectedGrantVersion:gate.grantVersion,expectedConsentVersion:gate.consentVersion,receivedAt:new Date(now).toISOString(),id:randomUUID()});
}

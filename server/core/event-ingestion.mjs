import { CAPABILITIES, PolicyError } from './capability-policy.mjs';

const EVENT_TYPES = new Set([
  'app_started',
  'sync_succeeded',
  'sync_failed',
  'capability_enabled',
  'capability_disabled',
  'permission_changed',
  'user_paused',
  'device_unlinked',
]);

const ERROR_CODES = new Set([
  'network_unavailable',
  'server_unavailable',
  'timeout',
  'permission_denied',
  'unknown',
]);

export function validateDeviceEvent(event) {
  if (!event || typeof event.eventId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(event.eventId)) {
    throw new PolicyError('invalid_event_id', 'eventId must be a UUID.');
  }
  if (!Number.isSafeInteger(event.sequence) || event.sequence < 1) {
    throw new PolicyError('invalid_sequence', 'sequence must be a positive safe integer.');
  }
  if (!EVENT_TYPES.has(event.eventType)) {
    throw new PolicyError('invalid_event_type', 'eventType is not supported.');
  }
  if (event.capability !== undefined && !CAPABILITIES.includes(event.capability)) {
    throw new PolicyError('unknown_capability', 'Event capability is not supported.');
  }
  if (!event.capability) {
    throw new PolicyError('missing_event_capability', 'Capability events require a capability identifier.');
  }

  const metadata = event.metadata ?? {};
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) {
    throw new PolicyError('invalid_event_metadata', 'metadata must be an object.');
  }
  for (const key of Object.keys(metadata)) {
    if (!['errorCode', 'durationMs'].includes(key)) {
      throw new PolicyError('unknown_event_metadata', 'Event metadata contains an unsupported field.');
    }
  }
  if (metadata.errorCode !== undefined && !ERROR_CODES.has(metadata.errorCode)) {
    throw new PolicyError('invalid_error_code', 'errorCode is not in the allowlist.');
  }
  if (metadata.durationMs !== undefined && (!Number.isSafeInteger(metadata.durationMs) || metadata.durationMs < 0 || metadata.durationMs > 3600000)) {
    throw new PolicyError('invalid_duration', 'durationMs is outside the accepted range.');
  }
  if (typeof event.occurredAt !== 'string' || !Number.isFinite(Date.parse(event.occurredAt))) {
    throw new PolicyError('invalid_event_time', 'occurredAt must be a valid timestamp.');
  }

  return Object.freeze({
    eventId: event.eventId,
    sequence: event.sequence,
    eventType: event.eventType,
    ...(event.capability ? { capability: event.capability } : {}),
    occurredAt: new Date(event.occurredAt).toISOString(),
    metadata: Object.freeze({
      ...(metadata.errorCode ? { errorCode: metadata.errorCode } : {}),
      ...(metadata.durationMs !== undefined ? { durationMs: metadata.durationMs } : {}),
    }),
  });
}

/**
 * Delegate final idempotency and sequence admission to one atomic repository
 * operation. A preflight read/classification is intentionally not sufficient.
 *
 * Repository contract: acceptEventAtomically must enforce the unique
 * (device_id,event_id) key and advance the per-device sequence in the same
 * transaction/compare-and-swap operation. It returns accepted, duplicate or
 * stale_sequence. A SQL adapter should lock the device sequence row (or use a
 * conditional update) and insert the event in one transaction.
 */
export async function ingestDeviceEvent(deviceId, input, repository, now = Date.now(), accountId = null) {
  if (typeof deviceId !== 'string' || !deviceId.trim()) {
    throw new PolicyError('invalid_device_id', 'deviceId is required.');
  }
  if (!repository || typeof repository.acceptEventAtomically !== 'function') {
    throw new PolicyError('atomic_repository_required', 'An atomic event repository is required.');
  }
  const event = validateDeviceEvent(input);
  const result = await repository.acceptEventAtomically({
    deviceId,
    accountId,
    ...event,
    receivedAt: new Date(now).toISOString(),
  });
  if (!['accepted', 'duplicate', 'stale_sequence', 'rejected', 'paused'].includes(result?.status)) {
    throw new PolicyError('invalid_repository_result', 'The event repository returned an invalid result.');
  }
  return result;
}

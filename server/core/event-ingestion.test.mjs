import test from 'node:test';
import assert from 'node:assert/strict';
import { ingestDeviceEvent, validateDeviceEvent } from './event-ingestion.mjs';

class AtomicMemoryRepository {
  constructor() {
    this.lastSequence = new Map();
    this.events = new Map();
  }

  async acceptEventAtomically(input) {
    const key = `${input.deviceId}:${input.eventId}`;
    if (this.events.has(key)) return { status: 'duplicate' };
    const last = this.lastSequence.get(input.deviceId) ?? 0;
    if (input.sequence <= last) return { status: 'stale_sequence' };
    this.events.set(key, input);
    this.lastSequence.set(input.deviceId, input.sequence);
    return { status: 'accepted' };
  }
}

const event = (overrides = {}) => ({
  eventId: '00000000-0000-4000-8000-000000000001',
  sequence: 1,
  eventType: 'capability_enabled',
  capability: 'device_health',
  occurredAt: '2026-11-27T10:00:00.000Z',
  metadata: { durationMs: 250 },
  ...overrides,
});

test('event payloads are allowlisted and normalized before repository admission', () => {
  const normalized = validateDeviceEvent(event());
  assert.equal(normalized.occurredAt, '2026-11-27T10:00:00.000Z');
  assert.equal(normalized.metadata.durationMs, 250);
  assert.throws(() => validateDeviceEvent(event({ metadata: { notificationText: 'private' } })), { code: 'unknown_event_metadata' });
  assert.throws(() => validateDeviceEvent(event({ eventType: 'capability_enabled', capability: undefined })), { code: 'missing_event_capability' });
  assert.throws(() => validateDeviceEvent(event({ eventType: 'sync_succeeded', capability: undefined })), { code: 'missing_event_capability' });
});

test('event ingestion requires an atomic repository adapter', async () => {
  await assert.rejects(() => ingestDeviceEvent('device-1', event(), {}), { code: 'atomic_repository_required' });
});

test('event ingestion preserves the account-wide paused result for HTTP policy mapping', async () => {
  const result = await ingestDeviceEvent('device-1', event(), { acceptEventAtomically: async () => ({ status: 'paused' }) });
  assert.deepEqual(result, { status: 'paused' });
});

test('duplicate concurrent submissions are admitted once', async () => {
  const repository = new AtomicMemoryRepository();
  const results = await Promise.all([
    ingestDeviceEvent('device-1', event(), repository),
    ingestDeviceEvent('device-1', event(), repository),
  ]);
  assert.deepEqual(results.map((item) => item.status).sort(), ['accepted', 'duplicate']);
  assert.equal(repository.events.size, 1);
});

test('different event IDs cannot race the same or stale device sequence', async () => {
  const repository = new AtomicMemoryRepository();
  const results = await Promise.all([
    ingestDeviceEvent('device-1', event({ eventId: '00000000-0000-4000-8000-000000000002', sequence: 4 }), repository),
    ingestDeviceEvent('device-1', event({ eventId: '00000000-0000-4000-8000-000000000003', sequence: 4 }), repository),
  ]);
  assert.deepEqual(results.map((item) => item.status).sort(), ['accepted', 'stale_sequence']);
});

test('invalid event IDs, sequence and error metadata are rejected', async () => {
  const repository = new AtomicMemoryRepository();
  await assert.rejects(() => ingestDeviceEvent('device-1', event({ eventId: 'bad-id' }), repository), { code: 'invalid_event_id' });
  await assert.rejects(() => ingestDeviceEvent('device-1', event({ sequence: 0 }), repository), { code: 'invalid_sequence' });
  await assert.rejects(() => ingestDeviceEvent('device-1', event({ metadata: { errorCode: 'raw-secret' } }), repository), { code: 'invalid_error_code' });
});

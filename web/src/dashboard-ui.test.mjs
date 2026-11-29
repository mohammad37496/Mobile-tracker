import test from 'node:test';
import assert from 'node:assert/strict';
import { buildSecurityEventsPath, getConnectivityPresentation, getSecurityEventDisplay, isDashboardSessionExpired, resolveSecurityEventDeviceFilter } from './dashboard-ui.mjs';

test('offline presentation becomes visible and online presentation requests recovery refresh', () => {
  assert.equal(getConnectivityPresentation(false).visible, true);
  assert.match(getConnectivityPresentation(false).message, /قطع است/);
  assert.equal(getConnectivityPresentation(true).visible, false);
  assert.match(getConnectivityPresentation(true).message, /به‌روزرسانی/);
});

test('security events path scopes account event list by device, date and opaque cursor', () => {
  const path = buildSecurityEventsPath({ deviceId:'device/1', from:'2026-11-01T00:00:00.000Z', to:'2026-11-28T00:00:00.000Z', cursor:'opaque + token' });
  const url = new URL(path, 'https://local.invalid');
  assert.equal(url.pathname, '/owner/security-events');
  assert.equal(url.searchParams.get('limit'), '50');
  assert.equal(url.searchParams.get('deviceId'), 'device/1');
  assert.equal(url.searchParams.get('from'), '2026-11-01T00:00:00.000Z');
  assert.equal(url.searchParams.get('to'), '2026-11-28T00:00:00.000Z');
  assert.equal(url.searchParams.get('cursor'), 'opaque + token');
});

test('security event device filter defaults to selected device but preserves explicit all-device and other-device choices', () => {
  assert.equal(resolveSecurityEventDeviceFilter({ selectedDeviceId:'device-a' }), 'device-a');
  assert.equal(resolveSecurityEventDeviceFilter({ selectedDeviceId:'device-b', currentValue:'', userSelected:true }), '');
  assert.equal(resolveSecurityEventDeviceFilter({ selectedDeviceId:'device-b', currentValue:'device-a', userSelected:true }), 'device-a');
});

test('notification request authentication expiry is distinguished from retryable authorization and service errors', () => {
  assert.equal(isDashboardSessionExpired({ status:401 }), true);
  assert.equal(isDashboardSessionExpired({ status:403 }), false);
  assert.equal(isDashboardSessionExpired({ status:503 }), false);
  assert.equal(isDashboardSessionExpired(new Error('offline')), false);
});

test('security event display uses an allowlist and never returns arbitrary metadata or message content', () => {
  const event = getSecurityEventDisplay({
    action:'device.revoked', createdAt:'2026-11-28T10:00:00.000Z', targetType:'device', targetId:'1234567890', actorType:'admin', outcome:'denied',
    title:'PRIVATE TITLE', body:'PRIVATE BODY', metadata:{ password:'secret', message:'private message' }, ipAddress:'192.0.2.1',
  });
  assert.deepEqual(event, {
    title:'لغو اتصال دستگاه', occurredAt:'2026-11-28T10:00:00.000Z', deviceId:'12345678', actorRole:'admin', outcome:'ردشده / ناموفق',
  });
  assert.doesNotMatch(JSON.stringify(event), /PRIVATE|secret|private message|192\.0\.2\.1/);
});

test('known device and account audit actions use explicit Persian labels while unknown actions stay generic', () => {
  const known = [
    'device.privacy_notice.accepted', 'device.capability_consent.updated', 'capability.device_health.granted',
    'capability.device_health.revoked', 'capability.selected_notification_metadata.granted',
    'capability.selected_notification_metadata.revoked', 'notification_allowlist.updated',
    'notification_history.deleted', 'account.collection_paused', 'account.collection_resumed',
    'device.sync_now.requested', 'device.sync_interval.updated', 'device.asset_code.updated',
  ];
  for (const action of known) assert.notEqual(getSecurityEventDisplay({ action }).title, 'رویداد امنیتی', action);
  assert.equal(getSecurityEventDisplay({ action:'untrusted.action' }).title, 'رویداد امنیتی');
});

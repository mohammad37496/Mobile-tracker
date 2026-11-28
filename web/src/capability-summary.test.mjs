import test from 'node:test';
import assert from 'node:assert/strict';
import { getCapabilitySummary } from './dashboard-state.mjs';

test('capability summary separates owner grant, device consent and Android permission', () => {
  const summary = getCapabilitySummary([
    { capability:'device_health', enabled:true, consentEnabled:false, osPermissionState:'not_required' },
    { capability:'selected_notification_metadata', enabled:true, consentEnabled:true, consentVersion:'notification-metadata-v2', acceptedConsentVersion:'notification-metadata-v2', privacyNoticeCurrent:true, osPermissionState:'denied' },
  ]);
  const health = summary.find((item) => item.capability === 'device_health');
  const notifications = summary.find((item) => item.capability === 'selected_notification_metadata');
  assert.equal(health.grant, 'مجوز مالک فعال');
  assert.equal(health.consent, 'رضایت روی دستگاه غیرفعال');
  assert.equal(health.permission, 'نیازی به مجوز Android ندارد');
  assert.equal(health.effective, 'دریافت داده غیرفعال است');
  assert.equal(notifications.grant, 'مجوز مالک فعال');
  assert.equal(notifications.consent, 'رضایت روی دستگاه فعال و به‌روز');
  assert.equal(notifications.permission, 'مجوز Android رد شده');
  assert.equal(notifications.effective, 'دریافت داده غیرفعال است');
});

test('unexposed location, app inventory and files are explicitly unavailable', () => {
  const summary = getCapabilitySummary([{ capability:'device_health', enabled:false }]);
  for (const capability of ['location', 'installed_app_inventory', 'user_selected_files']) {
    const item = summary.find((entry) => entry.capability === capability);
    assert.equal(item.available, false);
    assert.match(item.effective, /در دسترس نیست/);
  }
});

test('legacy location, app inventory and file records remain unavailable even when API says enabled', () => {
  const summary = getCapabilitySummary([
    { capability:'location', enabled:true, consentEnabled:true, osPermissionState:'granted' },
    { capability:'installed_app_inventory', enabled:true, consentEnabled:true },
    { capability:'user_selected_files', enabled:true, consentEnabled:true },
  ]);
  for (const capability of ['location', 'installed_app_inventory', 'user_selected_files']) {
    const item = summary.find((entry) => entry.capability === capability);
    assert.equal(item.available, false);
    assert.equal(item.effective, 'غیرفعال / در دسترس نیست');
    assert.match(item.grant, /ارائه نمی‌شود/);
  }
});

test('notification permission granted is still inactive until owner grant and device consent are both enabled', () => {
  const [notification] = getCapabilitySummary([{ capability:'selected_notification_metadata', enabled:false, consentEnabled:true, consentVersion:'notification-metadata-v2', acceptedConsentVersion:'notification-metadata-v2', privacyNoticeCurrent:true, osPermissionState:'granted' }]).filter((item) => item.capability === 'selected_notification_metadata');
  assert.equal(notification.permission, 'مجوز Android فعال');
  assert.equal(notification.effective, 'دریافت داده غیرفعال است');
});

test('stale device consent is visibly expired and never reported as effective for either capability', () => {
  const summary = getCapabilitySummary([
    { capability:'device_health', enabled:true, consentEnabled:true, consentVersion:'device-health-v4', acceptedConsentVersion:'device-health-v5', privacyNoticeCurrent:true, osPermissionState:'not_required' },
    { capability:'selected_notification_metadata', enabled:true, consentEnabled:true, consentVersion:'notification-metadata-v2', acceptedConsentVersion:'notification-metadata-v1', privacyNoticeCurrent:true, osPermissionState:'granted' },
  ]);
  for (const capability of ['device_health', 'selected_notification_metadata']) {
    const item = summary.find((entry) => entry.capability === capability);
    assert.match(item.consent, /منقضی یا قدیمی/);
    assert.equal(item.effective, 'دریافت داده غیرفعال است');
  }
});

test('a stale privacy notice is independently expired even when the capability consent version matches', () => {
  const [health] = getCapabilitySummary([{
    capability:'device_health', enabled:true, consentEnabled:true,
    consentVersion:'device-health-v5', acceptedConsentVersion:'device-health-v5',
    privacyNoticeCurrent:false, osPermissionState:'not_required',
  }]).filter((item) => item.capability === 'device_health');
  assert.match(health.consent, /منقضی یا قدیمی/);
  assert.equal(health.effective, 'دریافت داده غیرفعال است');
});

test('missing privacy-notice status fails closed instead of showing an effective capability', () => {
  const [health] = getCapabilitySummary([{
    capability:'device_health', enabled:true, consentEnabled:true,
    consentVersion:'device-health-v5', acceptedConsentVersion:'device-health-v5',
    osPermissionState:'not_required',
  }]).filter((item) => item.capability === 'device_health');
  assert.equal(health.effective, 'دریافت داده غیرفعال است');
});

test('global account pause prevents every in-scope capability from being presented as active', () => {
  const summary = getCapabilitySummary([
    { capability:'device_health', enabled:true, consentEnabled:true, consentVersion:'device-health-v5', acceptedConsentVersion:'device-health-v5', privacyNoticeCurrent:true, osPermissionState:'not_required' },
    { capability:'selected_notification_metadata', enabled:true, consentEnabled:true, consentVersion:'notification-metadata-v2', acceptedConsentVersion:'notification-metadata-v2', privacyNoticeCurrent:true, osPermissionState:'granted' },
  ], { accountPaused:true });
  for (const capability of ['device_health', 'selected_notification_metadata']) {
    const item = summary.find((entry) => entry.capability === capability);
    assert.equal(item.consent, 'رضایت روی دستگاه فعال و به‌روز');
    assert.equal(item.effective, 'غیرفعال / توقف سراسری حساب');
  }
});

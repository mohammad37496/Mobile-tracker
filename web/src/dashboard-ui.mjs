const SAFE_EVENT_TYPES = Object.freeze({
  device_enrolled: 'اتصال دستگاه',
  'device.enrolled': 'اتصال دستگاه',
  device_revoked: 'لغو اتصال دستگاه',
  'device.revoked': 'لغو اتصال دستگاه',
  capability_grant_changed: 'تغییر مجوز قابلیت',
  'capability.grant.changed': 'تغییر مجوز قابلیت',
  device_consent_changed: 'تغییر رضایت دستگاه',
  'device.consent.changed': 'تغییر رضایت دستگاه',
  global_pause_changed: 'تغییر مکث سراسری',
  'global_pause.changed': 'تغییر مکث سراسری',
  authentication_succeeded: 'ورود موفق',
  'auth.login.succeeded': 'ورود موفق',
  authentication_failed: 'ورود ناموفق',
  'auth.login.failed': 'ورود ناموفق',
  session_revoked: 'لغو نشست',
  'session.revoked': 'لغو نشست',
  'device.privacy_notice.accepted': 'پذیرش اطلاعیه حریم خصوصی',
  'device.capability_consent.updated': 'تغییر رضایت قابلیت دستگاه',
  'capability.device_health.granted': 'اعطای مجوز سلامت دستگاه',
  'capability.device_health.revoked': 'لغو مجوز سلامت دستگاه',
  'capability.selected_notification_metadata.granted': 'اعطای مجوز فراداده اعلان',
  'capability.selected_notification_metadata.revoked': 'لغو مجوز فراداده اعلان',
  'notification_allowlist.updated': 'به‌روزرسانی فهرست برنامه‌های مجاز',
  'notification_history.deleted': 'حذف تاریخچه اعلان‌ها',
  'account.collection_paused': 'توقف جمع‌آوری اطلاعات حساب',
  'account.collection_resumed': 'ازسرگیری جمع‌آوری اطلاعات حساب',
  'device.sync_now.requested': 'درخواست همگام‌سازی فوری',
  'device.sync_interval.updated': 'تغییر فاصله همگام‌سازی',
  'device.asset_code.updated': 'تغییر کد دارایی دستگاه',
});

export function getConnectivityPresentation(online) {
  return online
    ? { visible: false, message: 'ارتباط با سرور برقرار شد؛ به‌روزرسانی اطلاعات…', tone: 'online' }
    : { visible: true, message: 'ارتباط شبکه قطع است؛ اطلاعات نمایش‌داده‌شده ممکن است قدیمی باشد.', tone: 'offline' };
}

export function buildSecurityEventsPath({ deviceId = '', from = '', to = '', cursor = null } = {}) {
  const params = new URLSearchParams({ limit: '50' });
  if (deviceId) params.set('deviceId', deviceId);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  if (cursor) params.set('cursor', cursor);
  return `/owner/security-events?${params}`;
}

export function resolveSecurityEventDeviceFilter({ selectedDeviceId = '', currentValue = '', userSelected = false } = {}) {
  return userSelected ? currentValue : selectedDeviceId;
}

export function isDashboardSessionExpired(error) {
  return error?.status === 401;
}

/** Only explicitly approved, non-sensitive event fields are exposed to the UI. */
export function getSecurityEventDisplay(event = {}) {
  const action = typeof event.action === 'string' ? event.action : '';
  const outcome = event.outcome === 'denied' || event.outcome === 'failed' ? 'ردشده / ناموفق' : event.outcome === 'success' || event.outcome === 'succeeded' ? 'موفق' : 'ثبت‌شده';
  return {
    title: SAFE_EVENT_TYPES[action] || 'رویداد امنیتی',
    occurredAt: typeof event.createdAt === 'string' ? event.createdAt : '',
    deviceId: event.targetType === 'device' && typeof event.targetId === 'string' ? event.targetId.slice(0, 8) : '',
    actorRole: ['owner', 'admin', 'reader', 'system', 'user'].includes(event.actorType) ? event.actorType : 'نامشخص',
    outcome,
  };
}

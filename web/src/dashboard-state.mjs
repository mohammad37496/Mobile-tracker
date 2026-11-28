export function filterDevices(devices, query = '', status = 'all') {
  const normalized = String(query).trim().toLocaleLowerCase();
  return devices.filter((device) => {
    const matchesQuery = !normalized || `${device.assetCode ?? ''} ${device.label ?? device.name ?? ''} ${device.manufacturer ?? ''} ${device.model ?? ''}`.toLocaleLowerCase().includes(normalized);
    const matchesStatus = status === 'all' || (status === 'active' ? device.status === 'active' : status === 'revoked' ? device.status === 'revoked' : true);
    return matchesQuery && matchesStatus;
  });
}

export function getDashboardSummary(devices, recentMinutes = 15) {
  const active = devices.filter((device) => device.status === 'active');
  const revoked = devices.filter((device) => device.status === 'revoked');
  const recent = active.filter((device) => Number.isFinite(device.minutesSinceSeen) && device.minutesSinceSeen <= recentMinutes);
  return { total: devices.length, active: active.length, revoked: revoked.length, recent: recent.length };
}

export function revokeDevice(devices, deviceId) {
  return devices.map((device) => device.id === deviceId
    ? { ...device, status: 'revoked', capabilities: (device.capabilities ?? []).map((item) => ({ ...item, enabled: false })) }
    : device);
}

export function getDashboardPermissions(role) {
  const isOwner = role === 'owner';
  const canReadDashboard = isOwner || role === 'admin' || role === 'reader';
  return Object.freeze({
    isOwner,
    canReadDashboard,
    canReadCapabilities: canReadDashboard,
    canReadBatteryHistory: canReadDashboard,
    canReadSecurityEvents: canReadDashboard,
    canManageOrganizationMembers: isOwner,
    canManageDevices: isOwner,
    canManageNotifications: isOwner,
    canControlGlobalPause: isOwner,
  });
}

const CAPABILITY_LABELS = Object.freeze({
  device_health: 'سلامت و باتری',
  selected_notification_metadata: 'فراداده اعلان‌های انتخابی',
  location: 'موقعیت مکانی',
  installed_app_inventory: 'فهرست برنامه‌ها',
  user_selected_files: 'فایل‌های انتخاب‌شده',
});

export function getCapabilitySummary(items = [], { accountPaused = false } = {}) {
  const byName = new Map((Array.isArray(items) ? items : []).map((item) => [item.capability, item]));
  return Object.entries(CAPABILITY_LABELS).map(([capability, label]) => {
    const item = byName.get(capability);
    if (['location', 'installed_app_inventory', 'user_selected_files'].includes(capability)) {
      return { capability, label, available: false, grant: 'در این محصول ارائه نمی‌شود', consent: 'در دسترس نیست', permission: 'در دسترس نیست', effective: 'غیرفعال / در دسترس نیست' };
    }
    if (!item) return { capability, label, available: false, grant: 'در API محصول ارائه نشده', consent: 'در دسترس نیست', permission: 'در دسترس نیست', effective: 'غیرفعال / در دسترس نیست' };
    const grant = item.enabled === true ? 'مجوز مالک فعال' : 'مجوز مالک غیرفعال';
    const consentCurrent = item.consentEnabled === true && typeof item.acceptedConsentVersion === 'string' && item.consentVersion === item.acceptedConsentVersion && item.privacyNoticeCurrent === true;
    const consent = consentCurrent ? 'رضایت روی دستگاه فعال و به‌روز' : item.consentEnabled === true ? 'رضایت یا اطلاعیه حریم خصوصی منقضی یا قدیمی است؛ تأیید دوباره لازم است' : 'رضایت روی دستگاه غیرفعال';
    const permissionRequired = capability === 'selected_notification_metadata' || capability === 'location';
    const permission = !permissionRequired
      ? 'نیازی به مجوز Android ندارد'
      : item.osPermissionState === 'granted' ? 'مجوز Android فعال'
        : item.osPermissionState === 'denied' ? 'مجوز Android رد شده'
          : 'مجوز Android هنوز تأیید نشده';
    const otherwiseEffective = item.enabled === true && consentCurrent && (!permissionRequired || item.osPermissionState === 'granted');
    const effective = otherwiseEffective && accountPaused
      ? 'غیرفعال / توقف سراسری حساب'
      : otherwiseEffective ? 'فعال و آماده دریافت' : 'دریافت داده غیرفعال است';
    return { capability, label, available: true, grant, consent, permission, effective };
  });
}

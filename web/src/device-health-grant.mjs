export function parseDeviceHealthGrant(payload) {
  if (!payload || !Array.isArray(payload.items)) throw new TypeError('وضعیت مجوز دستگاه معتبر نیست.');
  const item = payload.items.find((candidate) => candidate?.capability === 'device_health');
  if (!item) throw new Error('مجوز سلامت دستگاه در پاسخ سرور وجود ندارد.');
  if (typeof payload.acceptedGrantVersion !== 'string' || !payload.acceptedGrantVersion.trim()) {
    throw new Error('نسخه متن رضایت مالک از سرور دریافت نشد.');
  }
  const version = Number(item.version);
  if (!Number.isSafeInteger(version) || version < 0) throw new Error('نسخه مجوز دستگاه معتبر نیست.');
  return {
    enabled: item.enabled === true,
    consentEnabled: item.consentEnabled === true,
    version,
    acceptedGrantVersion: payload.acceptedGrantVersion,
    osPermissionState: typeof item.osPermissionState === 'string' ? item.osPermissionState : 'unknown',
    consentVersion: typeof item.consentVersion === 'string' ? item.consentVersion : null,
    acceptedConsentVersion: typeof item.acceptedConsentVersion === 'string' ? item.acceptedConsentVersion : null,
    privacyNoticeCurrent: item.privacyNoticeCurrent === true,
    state: typeof item.state === 'string' ? item.state : 'unknown',
  };
}

export function createOwnerCapabilityGrantUpdate(grant, acceptedGrantVersion) {
  if (!grant || !Number.isSafeInteger(grant.version) || grant.version < 0 ||
      typeof grant.enabled !== 'boolean' ||
      typeof acceptedGrantVersion !== 'string' || !acceptedGrantVersion.trim()) {
    throw new TypeError('وضعیت فعلی مجوز یا نسخه متن تأییدشده برای تغییر معتبر نیست.');
  }
  return {
    enabled: !grant.enabled,
    expectedVersion: grant.version,
    grantVersion: acceptedGrantVersion,
  };
}

export function createDeviceHealthGrantUpdate(grant) {
  return createOwnerCapabilityGrantUpdate(grant, grant?.acceptedGrantVersion);
}

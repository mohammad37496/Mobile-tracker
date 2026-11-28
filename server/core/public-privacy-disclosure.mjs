function publicText(value, maxLength) {
  if (typeof value !== 'string') return null;
  const normalized = value.trim();
  if (normalized.length < 2 || normalized.length > maxLength || /[\u0000-\u001f\u007f]/.test(normalized)) return null;
  if (/^(?:todo|tbd|example|unknown|not configured|تکمیل نشده|نامشخص)$/i.test(normalized)) return null;
  return normalized;
}

export function publicPrivacyDisclosure(env = {}) {
  const disclosure = {
    controllerName: publicText(env.DEVICE_PRIVACY_CONTROLLER_NAME, 120),
    privacyContact: publicText(env.DEVICE_PRIVACY_CONTACT, 160),
    dataProcessorName: publicText(env.DEVICE_DATA_PROCESSOR_NAME, 120),
    dataRegion: publicText(env.DEVICE_DATA_REGION, 120),
    backupRetention: publicText(env.DEVICE_BACKUP_RETENTION, 160),
    auditRetention: publicText(env.DEVICE_AUDIT_RETENTION, 160),
  };
  return Object.freeze({ ...disclosure, configured: Object.values(disclosure).every((value) => value !== null) });
}

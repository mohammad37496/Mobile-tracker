export async function fetchNotificationHistory(request, path) {
  try {
    return await request(path);
  } catch (error) {
    if (error?.code !== 'notification_capability_disabled') throw error;
    return { authorized: false, items: [], nextCursor: null };
  }
}

export function getNotificationHistoryPresentation({ history, allowlist }) {
  const authorized = history?.authorized === true;
  return {
    authorized,
    items: authorized && Array.isArray(history.items) ? history.items : [],
    nextCursor: authorized ? history.nextCursor ?? null : null,
    eventCount: authorized && Number.isFinite(Number(allowlist?.eventCount)) ? Number(allowlist.eventCount) : null,
    lastNotificationAt: authorized ? allowlist?.lastNotificationAt ?? null : null,
  };
}

export function isNotificationConsentCurrent(capability) {
  return capability?.consentEnabled === true &&
    capability.consentVersion === capability.acceptedConsentVersion &&
    capability.privacyNoticeCurrent === true &&
    capability.state !== 'expired';
}

export function isNotificationCapabilityEffectivelyActive(capability, accountPaused) {
  return accountPaused === false && capability?.enabled === true &&
    isNotificationConsentCurrent(capability) &&
    capability.osPermissionState === 'granted' && capability.state === 'enabled';
}

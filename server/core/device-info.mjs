const DEVICE_INFO_KEYS = new Set(['manufacturer', 'model', 'androidVersion', 'androidSdk', 'appVersion']);

export function isValidDeviceInfo(deviceInfo) {
  return Boolean(deviceInfo && typeof deviceInfo === 'object' && !Array.isArray(deviceInfo) &&
    Object.keys(deviceInfo).every((key) => DEVICE_INFO_KEYS.has(key)) &&
    typeof deviceInfo.manufacturer === 'string' && deviceInfo.manufacturer.trim().length > 0 && deviceInfo.manufacturer.length <= 80 &&
    typeof deviceInfo.model === 'string' && deviceInfo.model.trim().length > 0 && deviceInfo.model.length <= 120 &&
    typeof deviceInfo.androidVersion === 'string' && deviceInfo.androidVersion.trim().length > 0 && deviceInfo.androidVersion.length <= 40 &&
    Number.isSafeInteger(deviceInfo.androidSdk) && deviceInfo.androidSdk >= 26 && deviceInfo.androidSdk <= 100 &&
    typeof deviceInfo.appVersion === 'string' && deviceInfo.appVersion.trim().length > 0 && deviceInfo.appVersion.length <= 40);
}

const ASSET_CODE = /^[A-Z0-9][A-Z0-9_-]{1,31}$/;

export function normalizeDeviceAssetCode(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toUpperCase();
  return ASSET_CODE.test(normalized) ? normalized : null;
}

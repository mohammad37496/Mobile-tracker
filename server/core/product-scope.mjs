export const PRODUCT_CAPABILITIES = Object.freeze(new Set(['device_health', 'selected_notification_metadata']));

export function isProductCapability(value) {
  return PRODUCT_CAPABILITIES.has(value);
}

const FIELDS = Object.freeze(['manufacturer', 'model', 'androidVersion', 'androidSdk', 'appVersion']);

export function extractDeviceMetadataChanges(chronologicalItems) {
  if (!Array.isArray(chronologicalItems)) throw new TypeError('تاریخچه مشخصات دستگاه معتبر نیست.');
  const changes = [];
  let previous = {};
  for (const item of chronologicalItems) {
    if (!item || typeof item !== 'object') continue;
    const current = {};
    for (const field of FIELDS) {
      const value = item[field];
      if (value !== null && value !== undefined && String(value).trim() !== '') current[field] = String(value).trim();
    }
    const changedFields = FIELDS.filter((field) => current[field] !== undefined && current[field] !== previous[field]);
    if (changedFields.length) {
      changes.push({
        observedAt: item.observedAt,
        initial: Object.keys(previous).length === 0,
        changedFields,
        metadata: { ...previous, ...current },
      });
    }
    previous = { ...previous, ...current };
  }
  return changes;
}

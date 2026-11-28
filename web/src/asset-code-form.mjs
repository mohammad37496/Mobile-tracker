export function bindAssetCodeForm(form, onSubmit) {
  if (!form || typeof form.addEventListener !== 'function' || typeof onSubmit !== 'function') return false;
  form.addEventListener('submit', onSubmit);
  return true;
}

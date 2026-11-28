export function getGlobalPausePresentation({ role, state, loading = false, saving = false, error = null }) {
  const visible = role === 'owner';
  const deleting = state?.deletionRequested === true;
  return {
    visible,
    disabled: loading || saving || (!state && !error) || deleting,
    label: loading ? 'در حال بررسی…' : error ? 'تلاش مجدد' : deleting ? 'حذف حساب در انتظار پردازش' : state?.collectionPaused ? 'ادامه جمع‌آوری' : 'مکث سراسری',
    title: error || (!state ? 'وضعیت مکث سراسری در دسترس نیست.' : deleting ? 'درخواست حذف حساب ثبت شده و جمع‌آوری تا پایان حذف متوقف است.' : state.collectionPaused ? 'با ادامه، جمع‌آوری داده برای همه دستگاه‌های حساب از سر گرفته می‌شود.' : 'جمع‌آوری داده برای همه دستگاه‌های حساب متوقف می‌شود.'),
    status: error ? 'وضعیت مکث سراسری دریافت نشد: ' + error : loading ? 'در حال دریافت وضعیت مکث سراسری…' : deleting ? 'درخواست حذف حساب ثبت شده است؛ سرور دریافت داده از همه دستگاه‌ها را مسدود می‌کند.' : state?.collectionPaused ? 'مکث سراسری فعال است؛ سرور دریافت داده از همه دستگاه‌ها را مسدود می‌کند.' : 'مکث سراسری غیرفعال است؛ مجوزهای مستقل هر دستگاه همچنان اعمال می‌شوند.',
  };
}

export function getGlobalPauseAction(state) {
  if (!state || state.deletionRequested) return null;
  const collectionPaused = !state.collectionPaused;
  return {
    collectionPaused,
    expectedVersion: state.version,
    confirmationMessage: collectionPaused
      ? 'جمع‌آوری داده برای همه دستگاه‌های این حساب متوقف شود؟'
      : 'برای ادامه جمع‌آوری داده از همه دستگاه‌های حساب، احراز هویت تازه لازم است. ادامه می‌دهید؟',
  };
}

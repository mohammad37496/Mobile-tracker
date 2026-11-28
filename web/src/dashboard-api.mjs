/** Fetch every cursor page without silently dropping records or looping forever. */
export async function fetchAllPages(fetchPage, firstPath, { maxPages = 1000 } = {}) {
  if (typeof fetchPage !== 'function' || typeof firstPath !== 'string' || !firstPath.startsWith('/')) {
    throw new TypeError('A page fetcher and same-origin API path are required.');
  }
  const items = [];
  const seenCursors = new Set();
  let path = firstPath;
  let pages = 0;
  while (path) {
    if (++pages > maxPages) throw new Error('The device list exceeded the pagination safety limit.');
    const page = await fetchPage(path);
    if (!page || !Array.isArray(page.items)) throw new Error('The API returned an invalid page.');
    items.push(...page.items);
    if (page.nextCursor == null) break;
    if (typeof page.nextCursor !== 'string' || !page.nextCursor || seenCursors.has(page.nextCursor)) {
      throw new Error('The API returned an invalid or repeated pagination cursor.');
    }
    seenCursors.add(page.nextCursor);
    path = firstPath + (firstPath.includes('?') ? '&' : '?') + 'cursor=' + encodeURIComponent(page.nextCursor);
  }
  return items;
}

export function apiErrorMessage(status, code) {
  if (code === 'invalid_cursor') return 'نشانه صفحه‌بندی معتبر نیست؛ فهرست را تازه‌سازی کنید.';
  if (code === 'stale_collection_pause') return 'وضعیت مکث توسط نشست دیگری تغییر کرده است؛ وضعیت تازه‌سازی شد.';
  if (code === 'recent_authentication_required') return 'برای این عملیات حساس، احراز هویت تازه از طریق درگاه سازمانی لازم است.';
  if (code === 'asset_code_conflict') return 'این کد دارایی قبلاً برای دستگاه دیگری در همین سازمان ثبت شده است.';
  if (code === 'invalid_asset_code') return 'کد دارایی باید ۲ تا ۳۲ نویسه از حروف لاتین، عدد، خط تیره یا زیرخط باشد.';
  if (code === 'export_not_ready') return '\u062e\u0631\u0648\u062c\u06cc \u0647\u0646\u0648\u0632 \u0622\u0645\u0627\u062f\u0647 \u0646\u06cc\u0633\u062a\u061b \u0648\u0636\u0639\u06cc\u062a \u062f\u0631\u062e\u0648\u0627\u0633\u062a \u0631\u0627 \u06a9\u0645\u06cc \u0628\u0639\u062f \u062f\u0648\u0628\u0627\u0631\u0647 \u0628\u0631\u0631\u0633\u06cc \u06a9\u0646\u06cc\u062f.';
  if (code === 'upload_url_expiry_unknown') return '\u0632\u0645\u0627\u0646 \u0627\u0646\u0642\u0636\u0627\u06cc URL \u0628\u0627\u0631\u06af\u0630\u0627\u0631\u06cc \u0645\u0634\u062e\u0635 \u0646\u06cc\u0633\u062a\u061b \u062d\u0630\u0641 \u0627\u0645\u0646 \u0645\u062a\u0648\u0642\u0641 \u0634\u062f\u0647 \u0627\u0633\u062a.';
  if (code === 'upload_intent_invalidated_by_collection_pause') return '\u0628\u0627\u0631\u06af\u0630\u0627\u0631\u06cc \u0642\u0628\u0644 \u0627\u0632 \u0645\u06a9\u062b \u0633\u0631\u0627\u0633\u0631\u06cc \u0635\u0627\u062f\u0631 \u0634\u062f\u0647 \u0648 \u0627\u0639\u062a\u0628\u0627\u0631 \u0622\u0646 \u0644\u063a\u0648 \u0634\u062f\u0647 \u0627\u0633\u062a.';
  if (code === 'export_expired' || status === 410) return 'مهلت نگهداری این خروجی پایان یافته است؛ یک درخواست خروجی تازه ثبت کنید.';
  if (status === 401 || code === 'unauthorized') return 'نشست معتبر نیست؛ ابتدا از درگاه ورود سازمانی وارد شوید.';
  if (status === 403 || code === 'forbidden') return 'این نقش یا حساب اجازه انجام این عملیات را ندارد.';
  if (code === 'upload_url_still_valid') return 'برای جلوگیری از بارگذاری نسخه جدید، حذف فایل تا پایان اعتبار نشانی بارگذاری و مهلت ایمنی به تعویق افتاده است؛ کمی بعد دوباره تلاش کنید.';
  if (status === 409) return 'وضعیت داده‌ها تغییر کرده است؛ صفحه را تازه‌سازی و دوباره بررسی کنید.';
  if (status === 413) return 'حجم درخواست از حد مجاز بیشتر است.';
  if (status === 429) return 'تعداد درخواست‌ها بیش از حد مجاز است؛ کمی بعد دوباره تلاش کنید.';
  if (status === 503) return 'این قابلیت موقتاً در دسترس نیست؛ سرویس وابسته هنوز پیکربندی یا آماده نشده است.';
  if (status >= 500) return 'سرویس با خطای داخلی روبه‌رو شد؛ بعداً دوباره تلاش کنید.';
  if (status === 404) return 'منبع درخواستی پیدا نشد یا هنوز داده‌ای برای آن ثبت نشده است.';
  return `درخواست با خطای ${status} انجام نشد.`;
}

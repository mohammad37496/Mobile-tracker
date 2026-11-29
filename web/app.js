import { parseDeviceHealthGrant, createDeviceHealthGrantUpdate, createOwnerCapabilityGrantUpdate } from './src/device-health-grant.mjs';
import { extractDeviceMetadataChanges } from './src/device-metadata-history.mjs';
import { filterDevices, getCapabilitySummary, getDashboardPermissions } from './src/dashboard-state.mjs';
import { getGlobalPauseAction, getGlobalPausePresentation } from './src/global-pause.mjs';
import { apiErrorMessage, fetchAllPages } from './src/dashboard-api.mjs';
import { buildSecurityEventsPath, getConnectivityPresentation, getSecurityEventDisplay, isDashboardSessionExpired, resolveSecurityEventDeviceFilter } from './src/dashboard-ui.mjs';
import { createOrganizationMembersApi, getMemberDisplay, validateMemberInput } from './src/dashboard-members.mjs';
import { fetchNotificationHistory, getNotificationHistoryPresentation, isNotificationConsentCurrent, isNotificationCapabilityEffectivelyActive } from './src/notification-history-state.mjs';
import { bindAssetCodeForm } from './src/asset-code-form.mjs';

const $ = (id) => document.getElementById(id);
const API = document.querySelector('meta[name="mobiletracker-api"]')?.content || '/v1';
const csrfToken = () => document.cookie.split(';').map((item) => item.trim()).find((item) => item.startsWith('dc_csrf='))?.slice(8) || '';
let devices = [];
let selectedId = null;
let refreshTimer = null;
let notificationCursor = null;
let notificationCapability = null;
let notificationAccountPaused = true;
let notificationAcceptedGrantVersion = null;
let notificationAllowlist = { packages:[], version:0, eventCount:0 };
let currentRole = null;
let globalPauseState = null;
let globalPauseError = null;
let globalPauseLoading = false;
let globalPauseSaving = false;
let refreshInFlight = false;
let securityEventCursor = null;
let securityRequestVersion = 0;
let securityEventFilterTouched = false;
let refreshAfterCurrent = false;
let organizationMembers = [];
let organizationMembersLoading = false;
let organizationMembersMutation = null;
let editingMemberId = null;
let editingMemberCredentialConfigured = false;
let organizationMembersError = null;

const escapeHtml = (value) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;' })[char]);
const formatDate = (value) => value ? new Date(value).toLocaleString('fa-IR', { dateStyle:'short', timeStyle:'short' }) : 'هنوز گزارشی ثبت نشده';
const numberFa = (value) => Number(value).toLocaleString('fa-IR');
const chargingLabel = (value) => value === true ? 'در حال شارژ' : value === false ? 'شارژ نمی‌شود' : 'وضعیت نامشخص';

async function request(path, options = {}) {
  const method = (options.method || 'GET').toUpperCase();
  const headers = { accept:'application/json', ...(options.body ? { 'content-type':'application/json' } : {}), ...options.headers };
  if (!['GET','HEAD'].includes(method) && path !== '/auth/login') headers['x-csrf-token'] = csrfToken();
  const response = await fetch(API + path, { ...options, method, headers, credentials:'same-origin', cache:'no-store' });
  if (response.status === 204) return null;
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const messages = {
      unauthorized:'نام کاربری یا رمز عبور صحیح نیست یا نشست شما پایان یافته است.',
      invalid_credentials:'نام کاربری یا رمز عبور صحیح نیست.',
      rate_limited:'تعداد تلاش‌ها زیاد است. کمی بعد دوباره امتحان کنید.',
      not_found:'دستگاه یا اطلاعات موردنظر پیدا نشد.',
      forbidden:'این عملیات برای حساب شما مجاز نیست.',
      member_username_unavailable:'این نام کاربری قبلاً استفاده شده است یا برای عضو مالک قابل استفاده نیست.',
      member_password_required:'برای این عضو باید رمز عبور جدید تعیین کنید.',
      owner_membership_protected:'دسترسی مالک قابل تغییر یا لغو نیست.',
      invalid_member_request:'نام کاربری، نقش یا رمز عبور با محدودیت‌های مجاز مطابقت ندارد.',
      invalid_member_id:'شناسه عضو معتبر نیست.',
    };
    const error = new Error(payload.error === 'recent_authentication_required' ? apiErrorMessage(response.status, payload.error) : messages[payload.error] || apiErrorMessage(response.status, payload.error));
    error.status = response.status;
    error.code = payload.error;
    throw error;
  }
  return payload;
}

function showToast(message) {
  const toast = $('toast');
  toast.textContent = message;
  toast.classList.add('visible');
  window.setTimeout(() => toast.classList.remove('visible'), 3000);
}

function showLogin() {
  window.clearInterval(refreshTimer);
  $('dashboard-view').hidden = true;
  $('login-view').hidden = false;
  $('username').focus();
}

function showDashboard() {
  $('login-view').hidden = true;
  $('dashboard-view').hidden = false;
  loadDashboard().catch(handleDashboardError);
  window.clearInterval(refreshTimer);
  refreshTimer = window.setInterval(() => {
    if (navigator.onLine && !refreshInFlight) loadDashboard().catch(handleDashboardError);
  }, 60000);
}

function renderRole() {
  const owner = getDashboardPermissions(currentRole).isOwner;
  document.querySelectorAll('[data-owner-only]').forEach((element) => { element.hidden = !owner; });
  ['notification-packages','notification-search','notification-package-filter','notification-from','notification-to'].forEach((id) => { if ($(id)) $(id).disabled = !owner; });
  if (!owner) $('load-more-notifications').hidden = true;
  $('role-label').hidden = false;
  $('role-label').textContent = ({ owner:'نقش: مالک', admin:'نقش: مدیر', reader:'نقش: مشاهده‌گر' })[currentRole] || 'نقش نامشخص';
  $('notifications').setAttribute('aria-label', owner ? 'مدیریت فراداده اعلان‌ها' : 'پنل اعلان‌ها؛ فقط مالک مجاز است');
  $('security-events').hidden = !getDashboardPermissions(currentRole).canReadSecurityEvents;
  $('organization-members').hidden = !getDashboardPermissions(currentRole).canManageOrganizationMembers;
}

function resetMemberForm() {
  editingMemberId = null;
  editingMemberCredentialConfigured = false;
  $('member-form').reset();
  $('member-username').readOnly = false;
  $('member-password').required = true;
  $('member-form-title').textContent = 'افزودن عضو یا تنظیم دسترسی';
  $('member-password-hint').textContent = 'برای ایجاد عضو، رمز عبور ۱۲ تا ۱۰۲۴ نویسه‌ای الزامی است.';
  $('member-save').textContent = 'ذخیره عضو';
  $('member-form-error').hidden = true;
}

function renderOrganizationMembers() {
  const target = $('organization-members-list');
  if (organizationMembersError) {
    target.innerHTML = `<p class="form-error">${escapeHtml(organizationMembersError)}</p>`;
    $('retry-members').hidden = false;
    return;
  }
  if (organizationMembersLoading) {
    target.innerHTML = '<p class="empty">در حال دریافت اعضای سازمان…</p>';
    $('retry-members').hidden = true;
    return;
  }
  if (!organizationMembers.length) {
    target.innerHTML = '<p class="empty">هنوز عضو دیگری برای این سازمان ثبت نشده است.</p>';
    $('retry-members').hidden = true;
    return;
  }
  target.innerHTML = organizationMembers.map((member) => {
    const safe = getMemberDisplay(member);
    const pending = organizationMembersMutation === safe.userId;
    const credentialLabel = safe.credentialConfigured ? 'اعتبار ورود تنظیم شده' : 'اعتبار ورود تنظیم نشده';
    return `<article class="organization-member"><div class="organization-member-main"><strong>${escapeHtml(safe.username || 'نام کاربری تنظیم نشده')}</strong><small>شناسه: ${escapeHtml(safe.userId)} · ${escapeHtml(safe.role)} · ${credentialLabel}</small><small>ایجاد: ${escapeHtml(formatDate(safe.createdAt))} · آخرین به‌روزرسانی: ${escapeHtml(formatDate(safe.updatedAt))}</small></div><div class="organization-member-actions"><button class="button secondary" type="button" data-member-edit="${escapeHtml(safe.userId)}" ${pending ? 'disabled' : ''}>ویرایش دسترسی</button><button class="button danger" type="button" data-member-revoke="${escapeHtml(safe.userId)}" ${pending ? 'disabled' : ''}>${pending ? 'در حال لغو…' : 'لغو دسترسی'}</button></div></article>`;
  }).join('');
  $('retry-members').hidden = true;
}

function renderOrganizationMembersError(error) {
  if (error?.status === 401 && error?.code !== 'recent_authentication_required') { showLogin(); return; }
  organizationMembersError = error?.message || 'دریافت اعضای سازمان ناموفق بود.';
  renderOrganizationMembers();
}

async function loadOrganizationMembers() {
  if (!getDashboardPermissions(currentRole).canManageOrganizationMembers) return;
  organizationMembersLoading = true;
  organizationMembersError = null;
  renderOrganizationMembers();
  try {
    const result = await createOrganizationMembersApi(request).list();
    organizationMembers = Array.isArray(result?.items) ? result.items : [];
    organizationMembersLoading = false;
    renderOrganizationMembers();
  } catch (error) {
    organizationMembersLoading = false;
    renderOrganizationMembersError(error);
    throw error;
  }
}

async function saveOrganizationMember(event) {
  event.preventDefault();
  if (!getDashboardPermissions(currentRole).canManageOrganizationMembers || organizationMembersMutation) return;
  const button = $('member-save');
  $('member-form-error').hidden = true;
  let payload;
  try {
    payload = validateMemberInput({
      username:$('member-username').value,
      role:$('member-role').value,
      password:$('member-password').value,
      ...(editingMemberId ? { userId:editingMemberId } : {}),
    }, { isCreate:!editingMemberId, credentialConfigured:editingMemberCredentialConfigured });
  } catch (error) {
    $('member-form-error').textContent = error.message;
    $('member-form-error').hidden = false;
    return;
  }
  organizationMembersMutation = editingMemberId || payload.username;
  button.disabled = true;
  button.textContent = 'در حال ذخیره…';
  try {
    await createOrganizationMembersApi(request).save(payload, { isCreate:!editingMemberId, credentialConfigured:editingMemberCredentialConfigured });
    showToast('دسترسی عضو ذخیره شد.');
    resetMemberForm();
    await loadOrganizationMembers();
  } catch (error) {
    if (error.status === 401 && error.code !== 'recent_authentication_required') { showLogin(); return; }
    $('member-form-error').textContent = error.message || 'ذخیره عضو ناموفق بود.';
    $('member-form-error').hidden = false;
  } finally {
    organizationMembersMutation = null;
    button.disabled = false;
    button.textContent = editingMemberId ? 'به‌روزرسانی عضو' : 'ذخیره عضو';
    renderOrganizationMembers();
  }
}

async function revokeOrganizationMember(userId) {
  if (!getDashboardPermissions(currentRole).canManageOrganizationMembers || organizationMembersMutation) return;
  if (!window.confirm(`دسترسی عضو «${userId}» لغو شود؟ این عضو دیگر نمی‌تواند وارد داشبورد شود.`)) return;
  organizationMembersMutation = userId;
  renderOrganizationMembers();
  try {
    await createOrganizationMembersApi(request).revoke(userId);
    if (editingMemberId === userId) resetMemberForm();
    showToast('دسترسی عضو لغو شد.');
    await loadOrganizationMembers();
  } catch (error) {
    renderOrganizationMembersError(error);
  } finally {
    organizationMembersMutation = null;
    renderOrganizationMembers();
  }
}

function renderConnectivity(online) {
  const view = getConnectivityPresentation(online);
  const banner = $('offline-banner');
  banner.hidden = !view.visible;
  banner.dataset.tone = view.tone;
  banner.textContent = view.message;
}

function renderGlobalPause() {
  const view = getGlobalPausePresentation({ role:currentRole, state:globalPauseState, loading:globalPauseLoading, saving:globalPauseSaving, error:globalPauseError });
  $('global-pause-panel').hidden = !view.visible;
  if (!view.visible) return;
  $('global-pause-status').textContent = view.status;
  $('global-pause-toggle').textContent = view.label;
  $('global-pause-toggle').title = view.title;
  $('global-pause-toggle').disabled = view.disabled;
  $('global-pause-toggle').className = `button ${globalPauseState?.collectionPaused ? 'primary' : 'secondary'}`;
}

async function loadGlobalPause() {
  if (currentRole !== 'owner') return;
  globalPauseLoading = true;
  globalPauseError = null;
  renderGlobalPause();
  try {
    globalPauseState = await request('/owner/settings');
  } catch (error) {
    globalPauseError = error.message;
    if (error.status === 401) throw error;
  } finally {
    globalPauseLoading = false;
    renderGlobalPause();
  }
}

async function changeGlobalPause() {
  if (globalPauseError || !globalPauseState) {
    await loadGlobalPause();
    return;
  }
  const action = getGlobalPauseAction(globalPauseState);
  if (!action || !window.confirm(action.confirmationMessage)) return;
  globalPauseSaving = true;
  globalPauseError = null;
  renderGlobalPause();
  try {
    globalPauseState = await request('/owner/settings/global-pause', {
      method:'PUT', body:JSON.stringify({ collectionPaused:action.collectionPaused, expectedVersion:action.expectedVersion }),
    });
    showToast(action.collectionPaused ? 'جمع‌آوری اطلاعات برای همه دستگاه‌ها متوقف شد.' : 'جمع‌آوری اطلاعات از سر گرفته شد.');
  } catch (error) {
    globalPauseError = error.status === 401 && error.code === 'recent_authentication_required'
      ? 'برای ادامه جمع‌آوری، احراز هویت تازه لازم است. از حساب خارج شوید و دوباره وارد شوید.'
      : error.message;
    if (error.status === 409) {
      try { globalPauseState = await request('/owner/settings'); globalPauseError = null; }
      catch (refreshError) { globalPauseError = refreshError.message; }
    }
    showToast(globalPauseError);
  } finally {
    globalPauseSaving = false;
    renderGlobalPause();
  }
}

function handleDashboardError(error) {
  if (error.status === 401) { showLogin(); return; }
  showToast(error.message || 'دریافت اطلاعات ناموفق بود.');
}

function isOnline(device) {
  return device.status === 'active' && device.lastSeenAt && Date.now() - new Date(device.lastSeenAt).getTime() <= 45 * 60 * 1000;
}

function renderStats() {
  const online = devices.filter(isOnline).length;
  const levels = devices.map((device) => device.batteryPercent).filter((value) => Number.isInteger(value));
  $('stat-total').textContent = numberFa(devices.length);
  $('stat-online').textContent = numberFa(online);
  $('stat-battery').textContent = levels.length ? `${numberFa(Math.round(levels.reduce((sum, value) => sum + value, 0) / levels.length))}٪` : '—';
}

function renderAlerts() {
  const alerts = [];
  for (const device of devices) {
    const label = device.assetCode || device.label || device.model || 'گوشی';
    if (device.status !== 'active') continue;
    if (!isOnline(device)) alerts.push({ type:'offline', title:`${label} آفلاین است`, detail:`آخرین ارتباط: ${formatDate(device.lastSeenAt)}` });
    if (Number.isInteger(device.batteryPercent) && device.batteryPercent <= 20 && device.charging !== true) {
      alerts.push({ type:'battery', title:`شارژ ${label} کم است`, detail:`باتری روی ${numberFa(device.batteryPercent)}٪ قرار دارد.` });
    }
  }
  $('alert-count').textContent = numberFa(alerts.length);
  $('alert-list').innerHTML = alerts.length ? alerts.map((alert) => `<article class="alert-item ${alert.type}"><span class="alert-symbol" aria-hidden="true">${alert.type === 'battery' ? '!' : '↯'}</span><div><strong>${escapeHtml(alert.title)}</strong><small>${escapeHtml(alert.detail)}</small></div></article>`).join('') : '<p class="empty">در حال حاضر هشداری وجود ندارد. وضعیت دستگاه‌ها به‌روز است.</p>';
}

function renderDevices() {
  const visibleDevices = filterDevices(devices, $('device-search')?.value || '', $('device-status-filter')?.value || 'all');
  $('device-list').innerHTML = visibleDevices.length ? visibleDevices.map((device) => {
    const online = isOnline(device);
    const battery = Number.isInteger(device.batteryPercent) ? `${numberFa(device.batteryPercent)}٪` : 'بدون گزارش باتری';
    return `<button type="button" class="device-card ${device.id === selectedId ? 'selected' : ''}" data-device="${escapeHtml(device.id)}"><span class="device-card-top"><span class="device-glyph" aria-hidden="true">▣</span><span class="connection ${online ? 'online' : ''}">${online ? 'آنلاین' : 'آفلاین'}</span></span><strong>${escapeHtml(device.assetCode || device.label || 'گوشی بدون کد دارایی')}</strong><small>${escapeHtml([device.manufacturer, device.model].filter(Boolean).join(' ') || 'مدل ثبت نشده')}</small><span class="device-battery"><b>${battery}</b><span>${chargingLabel(device.charging)}</span></span></button>`;
  }).join('') : `<p class="empty">${devices.length ? 'دستگاهی با این جست‌وجو و وضعیت پیدا نشد.' : 'هنوز گوشی‌ای به حساب شما متصل نشده است. اپلیکیشن را روی گوشی نصب و با همین حساب وارد کنید.'}</p>`;
  $('device-list').querySelectorAll('[data-device]').forEach((button) => button.addEventListener('click', () => selectDevice(button.dataset.device)));
}

function renderCapabilitySummary(items, error = null, accountPaused = false) {
  if (!items && error) {
    $('capability-summary').innerHTML = `<p class="form-error">دریافت وضعیت قابلیت‌ها ناموفق بود: ${escapeHtml(error)}</p>`;
    return;
  }
  if (!items) {
    $('capability-summary').innerHTML = '<p class="empty">در حال دریافت وضعیت مجوز و رضایت…</p>';
    return;
  }
  const summary = getCapabilitySummary(items, { accountPaused });
  $('capability-summary').innerHTML = `<div class="section-title"><div><p class="eyebrow">شفافیت دسترسی‌ها</p><h3>وضعیت مجوز و رضایت هر قابلیت</h3></div></div><div class="capability-grid">${summary.map((item) => `<article class="capability-item ${item.available ? '' : 'unavailable'}"><strong>${escapeHtml(item.label)}</strong><small>${escapeHtml(item.grant)}</small><small>${escapeHtml(item.consent)}</small><small>${escapeHtml(item.permission)}</small><b>${escapeHtml(item.effective)}</b></article>`).join('')}</div>`;
}

function renderDetail(device, capabilityPayload = null, capabilityError = null) {
  if (!device) {
    $('device-detail').innerHTML = '<div class="empty-state"><span class="empty-icon">▣</span><strong>هنوز دستگاهی انتخاب نشده است</strong><p>برای مشاهده جزئیات، یک گوشی را از فهرست انتخاب کنید.</p></div>';
    $('capability-summary').innerHTML = '<p class="empty">وضعیت قابلیت‌ها پس از انتخاب دستگاه نمایش داده می‌شود.</p>';
    return;
  }
  const owner = currentRole === 'owner';
  const capabilityItems = Array.isArray(capabilityPayload?.items) ? capabilityPayload.items : [];
  let healthGrant = null;
  if (capabilityPayload) {
    try { healthGrant = parseDeviceHealthGrant(capabilityPayload); }
    catch (error) { capabilityError = error.message; }
  }
  const online = isOnline(device);
  const percent = Number.isInteger(device.batteryPercent) ? device.batteryPercent : null;
  const batteryLabel = percent === null ? '—' : `${numberFa(percent)}٪`;
  const circumference = 188.5;
  const offset = circumference * (1 - (percent ?? 0) / 100);
  const accountPaused = capabilityPayload?.accountPaused !== false;
  const grantStatus = !healthGrant ? (capabilityError || 'در حال دریافت وضعیت مجوز از سرور…')
    : device.status !== 'active' ? 'این دستگاه فعال نیست.'
      : accountPaused && healthGrant.enabled ? 'مجوز مالک فعال است؛ توقف سراسری حساب دریافت داده را متوقف کرده است.'
      : healthGrant.enabled ? 'مجوز مالک فعال است.' : 'مجوز مالک غیرفعال است.';
  const healthConsentCurrent = device.status === 'active' && healthGrant?.consentEnabled === true &&
    healthGrant.privacyNoticeCurrent === true && healthGrant.state === 'enabled' &&
    typeof healthGrant.consentVersion === 'string' && healthGrant.consentVersion === healthGrant.acceptedConsentVersion;
  const consentStatus = device.status !== 'active' ? 'این دستگاه فعال نیست؛ اتصال باید دوباره برقرار شود.'
    : healthGrant?.consentEnabled && !healthConsentCurrent ? 'رضایت قبلی منقضی شده یا نسخه آن قدیمی است؛ رضایت را دوباره روی گوشی تأیید کنید.'
      : healthConsentCurrent ? 'رضایت روی گوشی نیز فعال و به‌روز است.'
      : healthGrant?.enabled ? 'برای شروع همگام‌سازی، رضایت را جداگانه روی گوشی فعال کنید.'
        : 'پس از مجوز مالک، رضایت جداگانه روی گوشی لازم است.';
  const grantControl = owner ? (healthGrant ? `<section class="health-grant-panel"><div class="health-grant-copy"><strong>مجوز مالک برای سلامت دستگاه</strong><small>${escapeHtml(grantStatus)}</small><small>${escapeHtml(consentStatus)}</small><small>این مجوز فقط مشخصات پایه و وضعیت باتری را پوشش می‌دهد.</small></div><button id="toggle-health-grant" class="button ${healthGrant.enabled ? 'danger' : 'secondary'}" type="button" ${device.status !== 'active' ? 'disabled' : ''}>${healthGrant.enabled ? 'لغو مجوز سلامت' : 'فعال‌سازی مجوز سلامت'}</button></section>`
    : `<section class="health-grant-panel"><div class="health-grant-copy"><strong>مجوز مالک برای سلامت دستگاه</strong><small>${escapeHtml(capabilityError || grantStatus)}</small></div></section>`) : '';
  const interval = [15,30,60].includes(device.syncIntervalMinutes) ? device.syncIntervalMinutes : 15;
  const canSyncNow = device.status === 'active' && capabilityPayload?.accountPaused === false &&
    healthGrant?.enabled === true && healthConsentCurrent;
  const syncControl = owner ? `<section class="sync-control-panel"><div class="sync-control-copy"><strong>زمان‌بندی همگام‌سازی</strong><small>فاصله ارسال خودکار اطلاعات این گوشی را انتخاب کن.</small></div><div class="sync-control-actions"><label class="sync-interval-label" for="sync-interval">فاصله همگام‌سازی</label><select id="sync-interval" ${device.status !== 'active' ? 'disabled' : ''}><option value="15" ${interval === 15 ? 'selected' : ''}>هر ۱۵ دقیقه</option><option value="30" ${interval === 30 ? 'selected' : ''}>هر ۳۰ دقیقه</option><option value="60" ${interval === 60 ? 'selected' : ''}>هر ۱ ساعت</option></select><button id="save-sync-interval" class="button secondary" type="button" ${device.status !== 'active' ? 'disabled' : ''}>ذخیره فاصله</button><button id="sync-now" class="button primary" type="button" ${canSyncNow ? '' : 'disabled'}>همگام‌سازی همین حالا</button></div><small class="sync-control-note">${canSyncNow ? 'درخواست فوری ثبت می‌شود؛ اگر اپ بسته باشد، گوشی در اولین نوبت اجرای پس‌زمینه آن را دریافت می‌کند. اندروید ممکن است زمان اجرا را به‌دلیل مدیریت باتری عقب بیندازد.' : 'برای همگام‌سازی، مجوز مالک و رضایت این دستگاه باید هر دو فعال باشند.'}</small></section>` : '';
  const assetCodeControl = owner ? `<form id="asset-code-form" class="asset-code-form"><div><strong>کد دارایی سازمان</strong><small>کد یکتای داخلی؛ نام، شماره تماس یا اطلاعات شخصی کارمند وارد نکنید.</small></div><label for="asset-code-input">کد دارایی</label><input id="asset-code-input" name="assetCode" type="text" minlength="2" maxlength="32" pattern="[A-Za-z0-9][A-Za-z0-9_-]{1,31}" value="${escapeHtml(device.assetCode || '')}" placeholder="MT-001" required autocomplete="off"><button class="button secondary" type="submit">ذخیره کد</button></form>` : '';
  const statusLabel = device.status === 'active' ? 'فعال' : device.status === 'revoked' ? 'لغوشده' : 'نامشخص';
  $('device-detail').innerHTML = `<div class="detail-heading"><div><p class="eyebrow">وضعیت فعلی گوشی</p><h3>${escapeHtml(device.assetCode || device.label || 'گوشی سازمانی')}</h3><p>${escapeHtml([device.manufacturer, device.model].filter(Boolean).join(' ') || 'مدل نامشخص')}</p></div><span class="connection ${online ? 'online' : ''}">${online ? 'آنلاین' : 'آفلاین'}</span></div><div class="battery-meter"><svg class="battery-ring" viewBox="0 0 76 76" role="img" aria-label="درصد باتری ${escapeHtml(batteryLabel)}"><circle class="battery-track" cx="38" cy="38" r="30"/><circle class="battery-progress" cx="38" cy="38" r="30" stroke-dasharray="${circumference}" stroke-dashoffset="${offset}"/><text x="38" y="42" text-anchor="middle">${escapeHtml(batteryLabel)}</text></svg><div><span>وضعیت باتری</span><b>${chargingLabel(device.charging)}</b><small>آخرین گزارش: ${escapeHtml(formatDate(device.batteryObservedAt || device.lastSeenAt))}</small></div></div><div class="device-facts"><div><span>کد دارایی</span><strong>${escapeHtml(device.assetCode || 'ثبت نشده')}</strong></div><div><span>وضعیت دستگاه</span><strong>${statusLabel}</strong></div><div><span>نسخه برنامه</span><strong>${escapeHtml(device.appVersion || 'نامشخص')}</strong></div><div><span>نسخه اندروید</span><strong>${escapeHtml(device.androidVersion || 'نامشخص')}</strong></div><div><span>آخرین ارتباط</span><strong>${escapeHtml(formatDate(device.lastSeenAt))}</strong></div><div><span>وضعیت اتصال</span><strong>${online ? 'آنلاین' : 'آفلاین'}</strong></div><div><span>شناسه دستگاه</span><strong>${escapeHtml(device.id.slice(0, 8))}…</strong></div></div>${assetCodeControl}${syncControl}${grantControl}${owner ? '<button id="revoke-device" class="button danger" type="button">لغو اتصال این گوشی</button>' : '<p class="muted">این حساب دسترسی مشاهده دارد؛ عملیات مدیریتی فقط برای مالک فعال است.</p>'}`;
  renderCapabilitySummary(capabilityPayload ? capabilityItems : null, capabilityError, accountPaused);
  if (!owner) return;
  const assetCodeForm = $('asset-code-form');
  bindAssetCodeForm(assetCodeForm, async (event) => {
    event.preventDefault();
    const form = $('asset-code-form');
    const button = form.querySelector('button[type="submit"]');
    button.disabled = true;
    try {
      await request(`/owner/devices/${encodeURIComponent(device.id)}/asset-code`, {
        method:'PUT', body:JSON.stringify({ assetCode:$('asset-code-input').value }),
      });
      showToast('کد دارایی دستگاه ثبت شد.');
      await loadDashboard();
    } catch (error) { handleDashboardError(error); button.disabled = false; }
  });
  $('save-sync-interval').addEventListener('click', async () => {
    const button = $('save-sync-interval'); button.disabled = true;
    try {
      const intervalMinutes = Number($('sync-interval').value);
      await request(`/owner/devices/${encodeURIComponent(device.id)}/sync-settings`, { method:'PUT', body:JSON.stringify({ intervalMinutes }) });
      showToast(`فاصله همگام‌سازی روی هر ${numberFa(intervalMinutes)} دقیقه تنظیم شد.`);
      await loadDashboard();
    } catch (error) { handleDashboardError(error); button.disabled = false; }
  });
  $('sync-now').addEventListener('click', async () => {
    const button = $('sync-now'); button.disabled = true;
    try {
      await request(`/owner/devices/${encodeURIComponent(device.id)}/sync-now`, { method:'POST' });
      showToast('درخواست همگام‌سازی ثبت شد؛ گوشی در اولین فرصت آن را اجرا می‌کند.');
      await loadDashboard();
    } catch (error) { handleDashboardError(error); button.disabled = false; }
  });
  if (healthGrant && device.status === 'active') $('toggle-health-grant').addEventListener('click', async () => {
    const enabling = !healthGrant.enabled;
    const disclosure = 'با فعال‌سازی، این دستگاه فقط می‌تواند مشخصات پایه و وضعیت باتری (درصد و شارژ) را به حساب خصوصی شما ارسال کند. هیچ موقعیت مکانی، فایل، برنامه نصب‌شده یا اعلانی جمع‌آوری نمی‌شود. رضایت جداگانه روی گوشی نیز لازم است.';
    if (!window.confirm(enabling ? disclosure : 'مجوز مالک سلامت این گوشی لغو شود؟ رضایت دستگاه نیز غیرفعال خواهد شد.')) return;
    const button = $('toggle-health-grant');
    button.disabled = true;
    try {
      await request(`/owner/devices/${encodeURIComponent(device.id)}/capabilities/device_health`, {
        method:'PUT', body:JSON.stringify(createDeviceHealthGrantUpdate(healthGrant)),
      });
      showToast(enabling ? 'مجوز مالک فعال شد؛ اکنون رضایت را روی گوشی نیز فعال کنید.' : 'مجوز مالک لغو شد و رضایت دستگاه نیز غیرفعال شد.');
      await selectDevice(device.id);
    } catch (error) {
      handleDashboardError(error);
      if (error.status === 409) await selectDevice(device.id).catch(handleDashboardError);
      else button.disabled = false;
    }
  });
  $('revoke-device').addEventListener('click', async () => {
    if (!window.confirm(`اتصال «${device.assetCode || device.label || device.model || 'این گوشی'}» لغو شود؟`)) return;
    try {
      await request(`/owner/devices/${encodeURIComponent(device.id)}/revoke`, { method:'POST' });
      showToast('اتصال گوشی لغو شد.');
      await loadDashboard();
    } catch (error) { handleDashboardError(error); }
  });
}

function renderHistory(items, device) {
  $('history-device').textContent = device?.assetCode || device?.label || device?.model || 'دستگاه انتخاب‌شده';
  if (!items.length) {
    $('battery-history').innerHTML = '<p class="empty">هنوز تاریخچه‌ای برای این گوشی ثبت نشده است. پس از اولین همگام‌سازی نمایش داده می‌شود.</p>';
    return;
  }
  const chronological = [...items].reverse();
  const chartCount = Math.min(96, chronological.length);
  const chartStep = chartCount > 1 ? (chronological.length - 1) / (chartCount - 1) : 0;
  const chartItems = Array.from({ length: chartCount }, (_, index) => chronological[Math.round(index * chartStep)]);
  const points = chartItems.map((item) => Number.isInteger(item.batteryPercent) ? item.batteryPercent : null).filter((value) => value !== null);
  const max = Math.max(100, ...points);
  const chartWidth = Math.max(360, chartItems.length * 44);
  const bars = chartItems.map((item, index) => {
    const value = Number.isInteger(item.batteryPercent) ? item.batteryPercent : 0;
    const height = Math.max(3, value / max * 105);
    const x = index * 44 + 12;
    const date = new Date(item.observedAt).toLocaleDateString('fa-IR', { month:'numeric', day:'numeric' });
    return `<g><title>${escapeHtml(formatDate(item.observedAt))}: ${numberFa(value)}٪</title><rect class="history-bar" x="${x}" y="${120 - height}" width="20" height="${height}" rx="4"/><text class="history-value" x="${x + 10}" y="${112 - height}" text-anchor="middle">${numberFa(value)}</text><text class="history-date" x="${x + 10}" y="145" text-anchor="middle">${escapeHtml(date)}</text></g>`;
  }).join('');
  const metadataChanges = extractDeviceMetadataChanges(chronological).reverse();
  const metadataLabels = { manufacturer:'سازنده', model:'مدل', androidVersion:'نسخه Android', androidSdk:'SDK', appVersion:'نسخه برنامه' };
  const metadataRows = metadataChanges.map((change) => {
    const changed = change.initial ? 'ثبت اولیه' : change.changedFields.map((field) => metadataLabels[field]).join('، ');
    const info = [
      change.metadata.manufacturer,
      change.metadata.model,
      change.metadata.androidVersion ? `Android ${change.metadata.androidVersion}` : null,
      change.metadata.androidSdk !== undefined ? `SDK ${change.metadata.androidSdk}` : null,
      change.metadata.appVersion ? `App ${change.metadata.appVersion}` : null,
    ].filter(Boolean).map(escapeHtml).join(' · ');
    return `<li><div><strong>${escapeHtml(changed)}</strong><small>${escapeHtml(formatDate(change.observedAt))}</small></div><span>${info || 'مشخصات ثبت نشده'}</span></li>`;
  }).join('');
  $('battery-history').innerHTML = `<div class="history-chart" role="img" aria-label="نمودار تغییرات درصد باتری"><svg class="history-svg" viewBox="0 0 ${chartWidth} 155" width="${chartWidth}" height="155" role="img" aria-label="تغییرات درصد باتری در گزارش‌های ۳۰ روز اخیر">${bars}</svg></div><p class="history-note">نمودار از کل بازه ۳۰ روزه با حداکثر ۹۶ نقطه نمونه‌برداری شده؛ فهرست زیر آخرین ۲۴ گزارش را نشان می‌دهد.</p><ol class="history-rows">${items.slice(0, 24).map((item) => `<li><span>${escapeHtml(formatDate(item.observedAt))}</span><strong>${Number.isInteger(item.batteryPercent) ? `${numberFa(item.batteryPercent)}٪` : 'نامشخص'}</strong><small>${chargingLabel(item.charging)}</small></li>`).join('')}</ol><section class="metadata-history"><div class="section-title"><h3>تاریخچه تغییر مشخصات پایه</h3><span class="muted">فقط تغییرات ثبت‌شده</span></div>${metadataRows ? `<ol class="metadata-history-rows">${metadataRows}</ol>` : '<p class="empty">هنوز تغییری در مشخصات پایه ثبت نشده است.</p>'}</section>`;
}

async function selectDevice(id) {
  selectedId = id;
  renderDevices();
  const device = devices.find((item) => item.id === id);
  notificationCapability = null;
  notificationAccountPaused = true;
  notificationAcceptedGrantVersion = null;
  notificationCursor = null;
  $('load-more-notifications').hidden = true;
  $('notification-count').textContent = '—';
  $('notification-app-count').textContent = '—';
  $('notification-last-sync').textContent = 'در حال دریافت…';
  $('notification-grant-status').textContent = 'در حال دریافت وضعیت مجوز…';
  ['notification-grant-toggle','save-notification-packages','filter-notifications','delete-notification-history'].forEach((controlId) => { if ($(controlId)) $(controlId).disabled = true; });
  renderDetail(device);
  $('battery-history').innerHTML = '<p class="empty">در حال دریافت تاریخچه باتری…</p>';
  const [historyResult, grantResult] = await Promise.allSettled([
    getDashboardPermissions(currentRole).canReadBatteryHistory ? request(`/owner/devices/${encodeURIComponent(id)}/battery-history?limit=3000`) : Promise.resolve(null),
    request(`/owner/devices/${encodeURIComponent(id)}/capabilities`),
  ]);
  if (selectedId !== id) return;
  if (!getDashboardPermissions(currentRole).canReadBatteryHistory) $('battery-history').innerHTML = '<p class="empty">تاریخچه باتری برای این نقش در دسترس نیست.</p>';
  else if (historyResult.status === 'fulfilled') renderHistory(historyResult.value.items || [], device);
  else if (historyResult.reason?.status === 401) { showLogin(); return; }
  else $('battery-history').innerHTML = `<p class="form-error">${escapeHtml(historyResult.reason?.message || 'دریافت تاریخچه ناموفق بود.')} <button id="retry-battery-history" class="button quiet" type="button">تلاش دوباره</button></p>`;
  $('retry-battery-history')?.addEventListener('click', () => selectDevice(id).catch(handleDashboardError));
  if (grantResult.status === 'fulfilled') {
    renderDetail(device, grantResult.value);
  } else {
    if (grantResult.reason?.status === 401) { showLogin(); return; }
    renderDetail(device, null, grantResult.reason?.message || 'دریافت وضعیت مجوز ناموفق بود.');
  }
  if (getDashboardPermissions(currentRole).canManageNotifications) {
    try {
      await loadNotifications(id);
    } catch (error) {
      if (isDashboardSessionExpired(error)) { showLogin(); return; }
      $('notification-history').innerHTML = `<p class="form-error">${escapeHtml(error.message)} <button id="retry-notifications" class="button quiet" type="button">تلاش دوباره</button></p>`;
      $('retry-notifications')?.addEventListener('click', () => loadNotifications(id).catch(handleDashboardError));
    }
  } else {
    $('notification-device').textContent = device.assetCode || device.label || 'دستگاه انتخاب‌شده';
    $('notification-history').innerHTML = '<p class="empty">مشاهده تاریخچه و مدیریت فراداده اعلان‌ها به نقش مالک محدود است. خلاصه وضعیت رضایت و مجوز این قابلیت در بخش «وضعیت مجوز و رضایت» نمایش داده می‌شود.</p>';
    ['notification-grant-toggle','save-notification-packages','filter-notifications','delete-notification-history','load-more-notifications'].forEach((id) => { if ($(id)) $(id).disabled = true; });
  }
  if (getDashboardPermissions(currentRole).canReadSecurityEvents) {
    $('security-event-device').value = resolveSecurityEventDeviceFilter({
      selectedDeviceId:id,
      currentValue:$('security-event-device').value,
      userSelected:securityEventFilterTouched,
    });
    await loadSecurityEvents().catch((error) => renderSecurityEventsError(error));
  }
}

function renderNotificationItems(items, append = false) {
  const target = $('notification-history');
  if (!append && !items.length) {
    target.innerHTML = '<p class="empty">در این بازه اعلان ثبت‌شده‌ای وجود ندارد. پس از فعال‌سازی دسترسی و دریافت اعلان جدید، تاریخچه نمایش داده می‌شود.</p>';
    return;
  }
  const html = items.map((item) => `<article class="notification-item"><div class="notification-app-icon">${escapeHtml((item.appLabel || item.packageName || '?').slice(0, 1))}</div><div class="notification-item-main"><strong>${escapeHtml(item.appLabel || 'برنامه ناشناس')}</strong><small>${escapeHtml(item.packageName)} · ${escapeHtml(item.category)}</small><span>${item.status === 'removed' ? 'اعلان حذف شده' : 'اعلان فعال'}</span></div><time>${escapeHtml(formatDate(item.receivedAt || item.postedAt))}</time></article>`).join('');
  if (append) target.insertAdjacentHTML('beforeend', html);
  else target.innerHTML = html;
}

async function loadNotifications(id, { cursor = null, append = false } = {}) {
  if (!id) return;
  const selectedDevice = devices.find((item) => item.id === id);
  $('notification-device').textContent = selectedDevice?.assetCode || selectedDevice?.label || 'دستگاه انتخاب‌شده';
  if (!append) $('notification-history').innerHTML = '<p class="empty">در حال دریافت تاریخچه اعلان‌ها…</p>';
  const params = new URLSearchParams({ limit:'25' });
  if (cursor) params.set('cursor', cursor);
  if ($('notification-search').value.trim()) params.set('search', $('notification-search').value.trim());
  if ($('notification-package-filter').value) params.set('package', $('notification-package-filter').value);
  if ($('notification-from').value) params.set('from', new Date(`${$('notification-from').value}T00:00:00Z`).toISOString());
  if ($('notification-to').value) params.set('to', new Date(Date.parse(`${$('notification-to').value}T00:00:00Z`) + 86400000).toISOString());
  const [allowlist, capabilities] = await Promise.all([
    request(`/owner/devices/${encodeURIComponent(id)}/notification-apps`),
    request(`/owner/devices/${encodeURIComponent(id)}/capabilities`),
  ]);
  const history = await fetchNotificationHistory(request, `/owner/devices/${encodeURIComponent(id)}/notification-metadata?${params}`);
  if (selectedId !== id) return;
  notificationAllowlist = allowlist || { packages:[], version:0, eventCount:0 };
  notificationCapability = (capabilities.items || []).find((item) => item.capability === 'selected_notification_metadata') || null;
  notificationAccountPaused = capabilities.accountPaused !== false;
  notificationAcceptedGrantVersion = typeof capabilities.acceptedGrantVersion === 'string' ? capabilities.acceptedGrantVersion : null;
  const historyPresentation = getNotificationHistoryPresentation({ history, allowlist:notificationAllowlist });
  $('notification-count').textContent = historyPresentation.eventCount == null ? '—' : numberFa(historyPresentation.eventCount);
  $('notification-app-count').textContent = numberFa((notificationAllowlist.packages || []).length);
  $('notification-last-sync').textContent = !historyPresentation.authorized
    ? 'تا فعال‌شدن رضایت و مجوز نمایش داده نمی‌شود'
    : historyPresentation.lastNotificationAt ? formatDate(historyPresentation.lastNotificationAt) : 'هنوز دریافت نشده';
  $('notification-packages').value = (notificationAllowlist.packages || []).join('\n');
  const selectedPackage = $('notification-package-filter').value;
  $('notification-package-filter').innerHTML = '<option value="">همه برنامه‌ها</option>' + (notificationAllowlist.packages || []).map((name) => `<option value="${escapeHtml(name)}">${escapeHtml(name)}</option>`).join('');
  if ((notificationAllowlist.packages || []).includes(selectedPackage)) $('notification-package-filter').value = selectedPackage;
  const notificationConsentCurrent = isNotificationConsentCurrent(notificationCapability);
  const notificationCapabilityActive = isNotificationCapabilityEffectivelyActive(notificationCapability, notificationAccountPaused);
  const grantState = !notificationCapability ? 'وضعیت مجوز موجود نیست'
    : !notificationCapability.enabled ? 'مجوز مالک غیرفعال است'
      : notificationAccountPaused ? 'توقف سراسری حساب فعال است؛ دریافت داده غیرفعال است'
      : notificationCapability.consentEnabled && !notificationConsentCurrent ? 'رضایت قبلی منقضی شده یا نسخه آن قدیمی است؛ صاحب گوشی باید دوباره تأیید کند'
        : notificationCapabilityActive ? 'مجوز مالک، رضایت به‌روز دستگاه و دسترسی اندروید فعال‌اند'
        : notificationCapability.consentEnabled ? 'در انتظار دسترسی اندروید'
          : 'در انتظار تأیید صاحب گوشی';
  $('notification-grant-status').textContent = grantState;
  $('notification-grant-toggle').textContent = notificationCapability?.enabled ? 'لغو مجوز مالک' : 'فعال‌سازی مجوز مالک';
  $('notification-grant-toggle').className = `button ${notificationCapability?.enabled ? 'danger' : 'secondary'}`;
  $('notification-grant-toggle').disabled = !notificationCapability || devices.find((item) => item.id === id)?.status !== 'active';
  $('save-notification-packages').disabled = !notificationCapability || devices.find((item) => item.id === id)?.status !== 'active';
  $('filter-notifications').disabled = !notificationCapability || !historyPresentation.authorized;
  $('delete-notification-history').disabled = !notificationCapability;
  if (historyPresentation.authorized) {
    renderNotificationItems(historyPresentation.items, append);
  } else {
    $('notification-history').innerHTML = '<p class="empty">تاریخچه و خلاصه اعلان‌ها تا فعال بودن مجوز مالک، رضایت دستگاه، دسترسی اعلان Android و اطلاعیه جاری نمایش داده نمی‌شود. مالک همچنان می‌تواند مجوز را دوباره فعال کند یا تاریخچه نگهداری‌شده را حذف کند.</p>';
  }
  notificationCursor = historyPresentation.nextCursor;
  $('load-more-notifications').hidden = !notificationCursor;
  $('load-more-notifications').disabled = false;
}

function renderSecurityEventsError(error, retryOptions = {}) {
  if (error?.status === 401) { showLogin(); return; }
  $('security-event-list').innerHTML = `<p class="form-error">${escapeHtml(error?.message || 'دریافت رویدادهای امنیتی ناموفق بود.')} <button id="retry-security-events" class="button quiet" type="button">تلاش دوباره</button></p>`;
  $('retry-security-events')?.addEventListener('click', () => loadSecurityEvents(retryOptions).catch((retryError) => renderSecurityEventsError(retryError, retryOptions)));
  $('load-more-security-events').hidden = true;
}

function renderSecurityEvents(items, append = false) {
  const target = $('security-event-list');
  if (!append && !items.length) {
    target.innerHTML = '<p class="empty">در این بازه رویداد امنیتی ثبت‌شده‌ای وجود ندارد.</p>';
    return;
  }
  const rows = items.map((event) => {
    const safe = getSecurityEventDisplay(event);
    const device = event.targetType === 'device' ? devices.find((item) => item.id === event.targetId) : null;
    const deviceLabel = device?.assetCode || device?.label || (safe.deviceId ? `${safe.deviceId}…` : 'حساب');
    return `<article class="security-event"><div><strong>${escapeHtml(safe.title)}</strong><small>${escapeHtml(deviceLabel)} · ${escapeHtml(safe.actorRole)} · ${escapeHtml(safe.outcome)}</small></div><time>${escapeHtml(formatDate(safe.occurredAt))}</time></article>`;
  }).join('');
  if (append) target.insertAdjacentHTML('beforeend', rows);
  else target.innerHTML = rows;
}

function securityEventFilters() {
  const fromValue = $('security-event-from').value;
  const toValue = $('security-event-to').value;
  if (fromValue && toValue && fromValue > toValue) throw new Error('تاریخ شروع باید پیش از تاریخ پایان باشد.');
  const oldest = new Date(Date.now() - 90 * 86400000);
  const from = fromValue ? new Date(`${fromValue}T00:00:00.000Z`) : null;
  const to = toValue ? new Date(`${toValue}T00:00:00.000Z`) : null;
  if ((from && from < oldest) || (to && to < oldest)) throw new Error('بازه گزارش رویدادهای امنیتی حداکثر ۹۰ روز است.');
  if (from && to && to.getTime() - from.getTime() > 90 * 86400000) throw new Error('بازه گزارش رویدادهای امنیتی حداکثر ۹۰ روز است.');
  return {
    deviceId: $('security-event-device').value,
    from: from ? from.toISOString() : '',
    to: to ? new Date(to.getTime() + 86400000).toISOString() : '',
  };
}

async function loadSecurityEvents({ cursor = null, append = false } = {}) {
  if (!getDashboardPermissions(currentRole).canReadSecurityEvents) return;
  let filters;
  try { filters = securityEventFilters(); }
  catch (error) { securityRequestVersion += 1; renderSecurityEventsError(error); return; }
  const requestVersion = ++securityRequestVersion;
  $('security-event-filter').disabled = true;
  $('load-more-security-events').disabled = true;
  if (!append) $('security-event-list').innerHTML = '<p class="empty">در حال دریافت رویدادهای امنیتی…</p>';
  try {
    if (!cursor) securityEventCursor = null;
    const page = await request(buildSecurityEventsPath({ ...filters, cursor }));
    if (requestVersion !== securityRequestVersion) return;
    if (!append) renderSecurityEvents(page.items || []);
    else renderSecurityEvents(page.items || [], true);
    securityEventCursor = page.nextCursor || null;
    $('load-more-security-events').hidden = !securityEventCursor;
  } catch (error) {
    if (requestVersion === securityRequestVersion) throw error;
  } finally {
    if (requestVersion === securityRequestVersion) {
      $('security-event-filter').disabled = false;
      $('load-more-security-events').disabled = false;
    }
  }
}

async function loadDashboard() {
  if (refreshInFlight) return;
  if (!navigator.onLine) { renderConnectivity(false); return; }
  refreshInFlight = true;
  $('refresh-button').disabled = true;
  try {
    const session = await request('/owner/session');
    currentRole = session.role;
    renderRole();
    await loadGlobalPause();
    devices = await fetchAllPages(request, '/owner/devices?limit=100');
    if (getDashboardPermissions(currentRole).canManageOrganizationMembers) {
      await loadOrganizationMembers().catch((error) => renderOrganizationMembersError(error));
    }
    const deviceFilter = $('security-event-device');
    const priorFilter = deviceFilter.value;
    deviceFilter.innerHTML = '<option value="">همه دستگاه‌ها</option>' + devices.map((device) => `<option value="${escapeHtml(device.id)}">${escapeHtml(device.assetCode || device.label || device.model || device.id.slice(0, 8))}</option>`).join('');
    deviceFilter.value = devices.some((device) => device.id === priorFilter) ? priorFilter : '';
    if (selectedId && !devices.some((device) => device.id === selectedId)) selectedId = null;
    if (!selectedId) selectedId = devices[0]?.id || null;
    renderStats();
    renderAlerts();
    renderDevices();
    renderDetail(devices.find((device) => device.id === selectedId));
    $('refresh-time').textContent = `آخرین به‌روزرسانی: ${new Date().toLocaleTimeString('fa-IR')}`;
    renderConnectivity(true);
    if (selectedId) await selectDevice(selectedId);
    else {
      renderHistory([], null);
      if (getDashboardPermissions(currentRole).canReadSecurityEvents) {
        $('security-event-device').value = '';
        await loadSecurityEvents().catch(renderSecurityEventsError);
      }
    }
  } finally {
    refreshInFlight = false;
    $('refresh-button').disabled = false;
    if (refreshAfterCurrent && navigator.onLine) {
      refreshAfterCurrent = false;
      Promise.resolve().then(() => loadDashboard().catch(handleDashboardError));
    }
  }
}

$('login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  const button = $('login-submit');
  $('login-error').hidden = true;
  button.disabled = true;
  try {
    await request('/auth/login', { method:'POST', body:JSON.stringify({ username:$('username').value.trim(), password:$('password').value }) });
    $('password').value = '';
    showDashboard();
  } catch (error) {
    $('login-error').textContent = error.message;
    $('login-error').hidden = false;
  } finally { button.disabled = false; }
});

$('logout-button').addEventListener('click', async () => {
  try { await request('/auth/logout', { method:'POST' }); }
  catch (error) { if (error.status !== 401) { showToast(error.message); return; } }
  devices = [];
  selectedId = null;
  showLogin();
});

$('refresh-button').addEventListener('click', () => loadDashboard().catch(handleDashboardError));
$('enroll-button').addEventListener('click', () => $('enroll-dialog').showModal());
$('device-search').addEventListener('input', renderDevices);
$('device-status-filter').addEventListener('change', renderDevices);
$('global-pause-toggle').addEventListener('click', () => changeGlobalPause().catch(handleDashboardError));
$('filter-notifications').addEventListener('click', () => selectedId && loadNotifications(selectedId).catch(handleDashboardError));
$('load-more-notifications').addEventListener('click', async () => {
  if (!selectedId || !notificationCursor) return;
  const button = $('load-more-notifications'); button.disabled = true;
  try { await loadNotifications(selectedId, { cursor:notificationCursor, append:true }); }
  catch (error) { handleDashboardError(error); }
  finally { button.disabled = false; }
});
$('save-notification-packages').addEventListener('click', async () => {
  if (!selectedId || !notificationCapability) return;
  const packages = [...new Set($('notification-packages').value.split(/[\s,;]+/).map((value) => value.trim()).filter(Boolean))];
  if (packages.length > 20) { showToast('حداکثر ۲۰ برنامه قابل انتخاب است.'); return; }
  const button = $('save-notification-packages'); button.disabled = true;
  try {
    await request(`/owner/devices/${encodeURIComponent(selectedId)}/notification-apps`, { method:'PUT', body:JSON.stringify({ packages, expectedVersion:notificationAllowlist.version || 0, grantVersion:'notification-metadata-v2' }) });
    showToast('فهرست برنامه‌های مجاز ذخیره شد.');
    await loadNotifications(selectedId);
  } catch (error) { handleDashboardError(error); }
  finally { button.disabled = false; }
});
$('notification-grant-toggle').addEventListener('click', async () => {
  if (!selectedId || !notificationCapability) return;
  const enabling = !notificationCapability.enabled;
  const disclosure = 'با فعال‌سازی، فقط فراداده اعلان‌های برنامه‌هایی که صریحاً انتخاب کرده‌اید از دستگاهی که صاحب آن رضایت داده است دریافت می‌شود. هیچ عنوان یا متن پیام و محتوای خصوصی منتقل نمی‌شود. ابتدا صاحب گوشی باید رضایت و دسترسی Android را نیز فعال کند.';
  if (!window.confirm(enabling ? disclosure : 'مجوز مالک برای دریافت فراداده اعلان‌های این دستگاه لغو شود؟')) return;
  const button = $('notification-grant-toggle'); button.disabled = true;
  try {
    await request(`/owner/devices/${encodeURIComponent(selectedId)}/capabilities/selected_notification_metadata`, {
      method:'PUT', body:JSON.stringify(createOwnerCapabilityGrantUpdate(notificationCapability, notificationAcceptedGrantVersion)),
    });
    showToast(enabling ? 'مجوز مالک ثبت شد؛ فعال‌سازی نهایی به رضایت و دسترسی صاحب گوشی وابسته است.' : 'مجوز مالک لغو شد.');
    await loadNotifications(selectedId);
  } catch (error) { handleDashboardError(error); }
  finally { button.disabled = false; }
});
$('delete-notification-history').addEventListener('click', async () => {
  if (!selectedId || !window.confirm('تمام تاریخچه فراداده اعلان‌های این دستگاه حذف شود؟ این کار قابل بازگشت نیست.')) return;
  const button = $('delete-notification-history'); button.disabled = true;
  try {
    const result = await request(`/owner/devices/${encodeURIComponent(selectedId)}/notification-metadata`, { method:'DELETE' });
    showToast(`${numberFa(result?.deletedCount || 0)} رکورد حذف شد.`);
    await loadNotifications(selectedId);
  } catch (error) { handleDashboardError(error); }
  finally { button.disabled = false; }
});

$('security-event-filter').addEventListener('click', () => loadSecurityEvents().catch(renderSecurityEventsError));
$('security-event-device').addEventListener('change', () => { securityEventFilterTouched = true; });
$('member-form').addEventListener('submit', saveOrganizationMember);
$('member-form-reset').addEventListener('click', resetMemberForm);
$('retry-members').addEventListener('click', () => loadOrganizationMembers().catch(renderOrganizationMembersError));
$('organization-members-list').addEventListener('click', (event) => {
  if (!getDashboardPermissions(currentRole).canManageOrganizationMembers) return;
  const editButton = event.target.closest('[data-member-edit]');
  const revokeButton = event.target.closest('[data-member-revoke]');
  if (editButton) {
    const userId = editButton.dataset.memberEdit;
    const member = organizationMembers.find((item) => item.userId === userId);
    if (!member) return;
    editingMemberId = userId;
    editingMemberCredentialConfigured = member.credentialConfigured === true;
    $('member-username').value = member.username || '';
    $('member-username').readOnly = false;
    $('member-role').value = member.role === 'reader' ? 'reader' : 'admin';
    $('member-password').value = '';
    $('member-password').required = !editingMemberCredentialConfigured;
    $('member-form-title').textContent = 'به‌روزرسانی دسترسی عضو';
    $('member-password-hint').textContent = editingMemberCredentialConfigured
      ? 'برای تغییر نقش، رمز را خالی بگذارید؛ برای جایگزینی رمز، رمز جدید ۱۲ تا ۱۰۲۴ نویسه‌ای وارد کنید.'
      : 'این عضو هنوز اعتبار ورود ندارد؛ برای فعال‌کردن ورود، رمز جدید ۱۲ تا ۱۰۲۴ نویسه‌ای الزامی است.';
    $('member-save').textContent = 'به‌روزرسانی عضو';
    $('member-form-error').hidden = true;
    $('member-username').focus();
  } else if (revokeButton) {
    revokeOrganizationMember(revokeButton.dataset.memberRevoke);
  }
});
$('load-more-security-events').addEventListener('click', async () => {
  if (!securityEventCursor) return;
  const retryOptions = { cursor:securityEventCursor, append:true };
  try { await loadSecurityEvents(retryOptions); }
  catch (error) { renderSecurityEventsError(error, retryOptions); }
});

window.addEventListener('offline', () => renderConnectivity(false));
window.addEventListener('online', () => {
  renderConnectivity(true);
  if (refreshInFlight) refreshAfterCurrent = true;
  else loadDashboard().catch(handleDashboardError);
});
renderConnectivity(navigator.onLine);

request('/auth/session').then(() => showDashboard()).catch((error) => {
  if (error.status === 401) showLogin();
  else { showLogin(); $('login-error').textContent = 'ارتباط با سرور برقرار نشد. بعداً دوباره تلاش کنید.'; $('login-error').hidden = false; }
});

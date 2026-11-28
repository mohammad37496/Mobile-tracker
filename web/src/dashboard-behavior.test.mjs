import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const html = await readFile(fileURLToPath(new URL('../index.html', import.meta.url)), 'utf8');
const app = await readFile(fileURLToPath(new URL('../app.js', import.meta.url)), 'utf8');

test('device detail renders explicit active/revoked status and current app version', () => {
  assert.match(app, /device\.status === 'active' \? 'فعال' : device\.status === 'revoked' \? 'لغوشده'/);
  assert.match(app, /device\.appVersion \|\| 'نامشخص'/);
});

test('admin and reader battery history uses the shared read permission rather than owner role', () => {
  assert.match(app, /canReadBatteryHistory \? request\(`\/owner\/devices/);
  assert.match(app, /تاریخچه باتری برای این نقش در دسترس نیست/);
});

test('security events panel exposes device/date filters, bounded endpoint and retry/pagination controls', () => {
  assert.match(html, /id="security-events"/);
  assert.match(html, /id="security-event-device"/);
  assert.match(html, /id="security-event-from"/);
  assert.match(html, /id="security-event-to"/);
  assert.match(app, /buildSecurityEventsPath\(\{ \.\.\.filters, cursor \}\)/);
  assert.match(app, /id="retry-security-events"/);
  assert.match(app, /load-more-security-events/);
  assert.match(app, /90 \* 86400000/);
});

test('offline and online events show connectivity state and resume refresh without overlap', () => {
  assert.match(html, /id="offline-banner"/);
  assert.match(app, /window\.addEventListener\('offline'/);
  assert.match(app, /window\.addEventListener\('online'/);
  assert.match(app, /if \(refreshInFlight\) return/);
  assert.match(app, /navigator\.onLine && !refreshInFlight/);
});

test('device list follows all cursor pages and security UI does not render raw event metadata', () => {
  assert.match(app, /fetchAllPages\(request, '\/owner\/devices\?limit=100'\)/);
  assert.match(app, /getSecurityEventDisplay\(event\)/);
  assert.doesNotMatch(app, /event\.metadata|event\.title|event\.body|event\.ipAddress/);
});

test('organization members panel and navigation are owner-only and hidden by default', () => {
  assert.match(html, /id="organization-members"[^>]*data-owner-only hidden/);
  assert.match(html, /href="#organization-members" data-owner-only hidden/);
  assert.match(app, /canManageOrganizationMembers\) return/);
  assert.match(app, /organization-members'\)\.hidden = !getDashboardPermissions\(currentRole\)\.canManageOrganizationMembers/);
  assert.match(app, /if \(getDashboardPermissions\(currentRole\)\.canManageOrganizationMembers\)/);
});

test('organization members form validates bounded fields and uses only the approved member API operations', () => {
  assert.match(html, /id="member-username"[^>]*minlength="3" maxlength="32" pattern="\[A-Za-z0-9\]\[A-Za-z0-9\._-\]\{2,31\}"/);
  assert.match(html, /id="member-password"[^>]*minlength="12" maxlength="1024"/);
  assert.match(html, /id="member-role"/);
  assert.match(app, /createOrganizationMembersApi\(request\)\.list\(\)/);
  assert.match(app, /createOrganizationMembersApi\(request\)\.save\(payload, \{ isCreate:!editingMemberId, credentialConfigured:editingMemberCredentialConfigured \}\)/);
  assert.match(app, /createOrganizationMembersApi\(request\)\.revoke\(userId\)/);
  assert.match(app, /window\.confirm\(`دسترسی عضو/);
  assert.match(app, /organizationMembersMutation/);
});

test('member list renders allowlisted metadata through HTML escaping and never renders credential fields', () => {
  assert.match(app, /getMemberDisplay\(member\)/);
  assert.match(app, /escapeHtml\(safe\.userId\)/);
  assert.match(app, /escapeHtml\(safe\.username \|\| 'نام کاربری تنظیم نشده'\)/);
  assert.match(app, /escapeHtml\(formatDate\(safe\.updatedAt\)\)/);
  assert.match(app, /safe\.credentialConfigured \? 'اعتبار ورود تنظیم شده'/);
  assert.doesNotMatch(app, /member\.(password|passwordHash|credentialHash|hash)/);
  assert.match(html, /رمز عبور یا هش آن در فهرست نمایش داده نمی‌شود/);
});

test('recent-authentication-required remains an inline members error rather than logging the owner out', () => {
  assert.match(app, /error\?\.status === 401 && error\?\.code !== 'recent_authentication_required'/);
  assert.match(app, /error\.status === 401 && error\.code !== 'recent_authentication_required'/);
});

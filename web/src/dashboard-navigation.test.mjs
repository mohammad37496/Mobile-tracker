import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

const html = await readFile(fileURLToPath(new URL('../index.html', import.meta.url)), 'utf8');
const app = await readFile(fileURLToPath(new URL('../app.js', import.meta.url)), 'utf8');
const grantModule = await readFile(fileURLToPath(new URL('./device-health-grant.mjs', import.meta.url)), 'utf8');

test('private tracker navigation includes the notification metadata panel', () => {
  const links = [...html.matchAll(/<a class="nav-item(?: active)?" href="#([^"]+)"/g)].map((match) => match[1]);
  const sectionIds = new Set([...html.matchAll(/\bid="([^"]+)"/g)].map((match) => match[1]));
  assert.deepEqual(links, ['overview', 'devices', 'alerts', 'history', 'security-events', 'organization-members', 'notifications']);
  for (const id of links) assert.ok(sectionIds.has(id), `navigation target #${id} must exist`);
});

test('dashboard requires a username and password and never stores a browser bearer token', () => {
  assert.match(html, /name="username"[\s\S]*?autocomplete="username"/);
  assert.match(html, /name="password"[\s\S]*?type="password"/);
  assert.match(app, /request\('\/auth\/login'/);
  assert.match(app, /credentials:'same-origin'/);
  assert.doesNotMatch(app, /localStorage|sessionStorage|Authorization\s*:/);
});

test('dashboard surfaces low-battery and offline alerts from received device status', () => {
  assert.match(app, /batteryPercent\s*<=\s*20/);
  assert.match(app, /45\s*\*\s*60\s*\*\s*1000/);
  assert.match(html, /id="alert-list"/);
  assert.match(html, /id="battery-history"/);
});

test('dashboard exposes health and selected notification metadata while keeping device consent separate', () => {
  assert.match(app, /\/owner\/devices\/\$\{encodeURIComponent\(device\.id\)\}\/capabilities\/device_health/);
  assert.match(grantModule, /acceptedGrantVersion/);
  assert.match(app, /رضایت را جداگانه روی گوشی فعال کنید/);
  assert.match(app, /selected_notification_metadata/);
  assert.match(app, /\/notification-metadata\?/);
  assert.match(app, /\/notification-apps/);
  assert.match(html, /id="notifications"/);
  assert.match(html, /id="notification-grant-status"/);
});

test('notification owner grants use the accepted grant version returned by the capabilities API', () => {
  assert.match(app, /notificationAcceptedGrantVersion = typeof capabilities\.acceptedGrantVersion === 'string'/);
  assert.match(app, /createOwnerCapabilityGrantUpdate\(notificationCapability, notificationAcceptedGrantVersion\)/);
  assert.doesNotMatch(app, /grantVersion:'owner-grant-v1'/);
});

test('role-aware dashboard loads the owner session and hides owner-only controls for other roles', () => {
  assert.match(app, /request\('\/owner\/session'\)/);
  assert.match(app, /currentRole === 'owner'/);
  assert.match(html, /data-owner-only/);
  assert.match(app, /این حساب دسترسی مشاهده دارد/);
});

test('dashboard exposes global pause controls with optimistic version and recent-auth handling', () => {
  assert.match(app, /request\('\/owner\/settings'\)/);
  assert.match(app, /request\('\/owner\/settings\/global-pause'/);
  assert.match(app, /expectedVersion:action\.expectedVersion/);
  assert.match(app, /recent_authentication_required/);
  assert.match(html, /id="global-pause-toggle"/);
});

test('device search and status filters are wired to the shared state helper', () => {
  assert.match(app, /filterDevices\(devices/);
  assert.match(app, /device-search/);
  assert.match(app, /device-status-filter/);
});

test('dashboard loads the full bounded history window and renders device metadata changes', () => {
  assert.match(app, /battery-history\?limit=3000/);
  assert.match(app, /extractDeviceMetadataChanges\(chronological\)/);
  assert.match(app, /تاریخچه تغییر مشخصات پایه/);
  assert.match(app, /آخرین ۲۴ گزارش/);
});

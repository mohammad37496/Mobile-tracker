import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const html = await readFile(new URL('../landing.html', import.meta.url), 'utf8');
const featurePage = await readFile(new URL('../features.html', import.meta.url), 'utf8');
const helpPage = await readFile(new URL('../help.html', import.meta.url), 'utf8');
const aboutPage = await readFile(new URL('../about.html', import.meta.url), 'utf8');
const publicStyles = await readFile(new URL('../public-pages.css', import.meta.url), 'utf8');
const landingStyles = await readFile(new URL('../landing.css', import.meta.url), 'utf8');

test('public landing page introduces the transparent organization device product and links to private sign-in', () => {
  assert.match(html, /مدیریت امن و شفاف ناوگان موبایل/);
  assert.match(html, /href="\/dashboard"/);
  assert.match(html, /رضایت مستقل/);
  assert.match(html, /فراداده انتخابی اعلان/);
  assert.match(html, /محتوای پیام‌ها، مخاطبان، تماس‌ها و فایل‌های شخصی جمع‌آوری نمی‌شوند/);
  assert.doesNotMatch(html, /خواندن پیامک|ضبط تماس|مکان‌یابی مخفی|کنترل دوربین/);
});

test('public landing page uses local assets and provides accessible page navigation', () => {
  assert.match(html, /href="\.\/landing\.css"/);
  assert.match(html, /class="skip-link" href="#main"/);
  assert.match(html, /<main id="main">/);
  assert.match(html, /aria-label="ناوبری اصلی"/);
});

test('public navigation links to real feature, help and about pages on desktop and mobile', () => {
  for (const path of ['/features', '/help', '/about']) {
    assert.ok(html.includes(`href="${path}"`), `landing page must link to ${path}`);
    assert.ok(featurePage.includes(`href="${path}"`), `feature page must link to ${path}`);
    assert.ok(helpPage.includes(`href="${path}"`), `help page must link to ${path}`);
    assert.ok(aboutPage.includes(`href="${path}"`), `about page must link to ${path}`);
  }
  assert.match(html, /class="mobile-menu"/);
  assert.match(landingStyles, /\.mobile-menu\{display:none/);
  assert.match(landingStyles, /@media\(max-width:700px\)/);
  assert.match(publicStyles, /@media\(max-width:760px\)/);
});

test('public product pages are Persian RTL and describe only implemented capabilities', () => {
  for (const page of [featurePage, helpPage, aboutPage]) {
    assert.match(page, /<html lang="fa" dir="rtl">/);
    assert.match(page, /href="\.\/landing\.css"/);
    assert.match(page, /href="\.\/public-pages\.css"/);
    assert.match(page, /href="\/dashboard"/);
  }
  assert.match(featurePage, /فراداده انتخابی اعلان/);
  assert.match(helpPage, /رضایت مستقل/);
  assert.match(aboutPage, /کنترل دوطرفه/);
  assert.match(featurePage, /چه چیزهایی عمداً پشتیبانی نمی‌شوند/);
  assert.match(featurePage, /خارج از محدوده محصول است/);
});

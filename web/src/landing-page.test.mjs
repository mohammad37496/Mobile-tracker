import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const html = await readFile(new URL('../landing.html', import.meta.url), 'utf8');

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

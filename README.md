# Mobile Tracker

سامانه سازمانی مدیریت شفاف دستگاه‌های Android متعلق به سازمان یا تخصیص‌یافته به کارکنان؛ هر دستگاه با اطلاع‌رسانی نسخه‌بندیشده پیش از ورود، احراز هویت و اعتبارنامه مستقل ثبت می‌شود. دسترسی داشبورد بر اساس عضویت حساب و نقش‌های owner/admin/reader محدود است.

## امکانات نسخه فعلی

- اپلیکیشن Native Android با Kotlin و شناسه بسته `dev.mobiletracker.companion`.
- ورود خصوصی با نام کاربری و رمز عبور؛ رمز در گوشی ذخیره نمی‌شود.
- اعتبارنامه اختصاصی هر دستگاه در Android Keystore و چرخش refresh token.
- اتصال چند گوشی به یک حساب، نمایش سازنده/مدل/نسخه اندروید و برنامه، تاریخچه تغییر مشخصات پایه و لغو اتصال مستقل هر گوشی.
- خواندن درصد باتری و وضعیت شارژ پس از فعال بودن مجوز مالک و رضایت صریح همان دستگاه.
- اطلاعیه حریم خصوصی نسخه `privacy-notice-v2` با متن فارسی و انگلیسی متناسب با زبان دستگاه پیش از ورود؛ ثبت رسید برای همان دستگاه در Backend با زمان ثبت سمت سرور و الزام نسخه جاری در ورود، challenge و مسیرهای ingestion.
- دریافت اختیاری و metadata-only اعلان‌ها: فقط پس از فعال‌سازی مستقل Notification Access در Android، رضایت مستقل دستگاه، انتخاب دستی حداکثر ۲۰ برنامه در گوشی و allowlist مستقل مالک؛ فقط نام بسته/برچسب برنامه، دسته‌بندی، زمان، hash کلید مبهم و وضعیت active/removed. عنوان، متن، نام فرستنده، extras، تصویر و پیوست اعلان خوانده یا ذخیره نمی‌شوند.
- تنظیم فاصله همگام‌سازی هر دستگاه از پنل مالک (۱۵، ۳۰ یا ۶۰ دقیقه)، درخواست دستی و پشتیبانی Firebase Cloud Messaging برای ارسال فرمان data-only؛ در نبود تنظیمات Firebase، درخواست روی سرور ذخیره می‌شود تا اجرای بعدی اپ آن را دریافت کند.
- همگام‌سازی پس‌زمینه با JobScheduler و job یک‌بارهٔ پایدارشونده در راه‌اندازی مجدد: فاصلهٔ عادی ۱۵ دقیقه و در خطاهای موقت متوالی ۳۰ و سپس حداکثر ۶۰ دقیقه؛ پس از موفقیت به ۱۵ دقیقه بازمی‌گردد. زمان اجرا ممکن است با Doze و سیاست سازنده گوشی عقب بیفتد و تضمین دقیق ۱۵ دقیقه‌ای نیست.
- اگر نتیجهٔ چرخش refresh token مبهم باشد (قطع ارتباط یا خطای ۵xx)، اعتبارنامهٔ رمز‌شده حذف نمی‌شود اما وضعیت عدم‌قطعیت محلی ثبت و refresh خودکار متوقف می‌شود تا مالک دوباره با نام کاربری/رمز عبور وارد شود. پاسخ ۴۲۹ توکن را حفظ می‌کند؛ پاسخ قطعی ۴۰۱/۴۰۹ اعتبارنامه را لغو می‌کند.
- پنل وب فارسی RTL با ورود امن، نقش‌های owner/admin/reader، وضعیت آنلاین/آفلاین، نسخه برنامه، سلامت و تاریخچه ۳۰ روزه، رضایت‌ها و مجوزها، تاریخچه اعلان‌های مجاز فقط برای owner و رویدادهای امنیتی امن با فیلتر حساب/دستگاه/زمان.
- PostgreSQL به‌عنوان منبع اصلی داده، API با کنترل مالکیت، rate limit و HTTPS.
- پردازش Worker مستقل زیر supervisor همان Docker App برای صف‌های پایدار، نگهداری و پاک‌سازی داده‌های منقضی‌شده.

## ساختار

| مسیر | مسئولیت |
|---|---|
| `android/` | اپ اندروید و همگام‌سازی امن |
| `server/` | API، PostgreSQL، migrationها و worker |
| `web/` | صفحات عمومی فارسی (`/`، `/features`، `/help`، `/about`)، پنل خصوصی `/dashboard` و واکشی هم‌مبدأ API |
| `contracts/openapi.yaml` | قرارداد API |
| `docs/` | معماری، امنیت و راهنمای استقرار |
| `liara.json` | تنظیمات برنامه اصلی Liara |
| `server/Dockerfile` | تصویر ترکیبی API، داشبورد و Worker |
| `liara.worker.json` | تنظیمات قدیمی split-worker؛ در استقرار فعلی استفاده نمی‌شود |

## اجرای محلی

پیش‌نیازها: Node.js 24، Android SDK و JDK سازگار با Gradle wrapper.

```powershell
cd 'D:\hirmand\my mobile tracker\server'
npm.cmd ci
npm.cmd test
```

```powershell
cd 'D:\hirmand\my mobile tracker\web'
npm.cmd ci
npm.cmd test
npm.cmd run build
```

```powershell
cd 'D:\hirmand\my mobile tracker'
.\gradlew.bat :android:app:testDebugUnitTest :android:app:assembleDebug :android:app:lintDebug
```

برای اجرای API، فایل `.env.example` را به `.env` کپی کنید، PostgreSQL محلی را تنظیم کنید و از `server/` فرمان `npm.cmd run start` را اجرا کنید. قبل از آن باید migrationها و حساب مالک اولیه ایجاد شده باشند. رمز مالک با `npm.cmd run auth:hash-owner-password` به شکل تعاملی هش می‌شود.

## استقرار Liara

راهنمای کامل PostgreSQL، حساب مالک، متغیرهای محیطی، اجرای migration، استقرار یک Docker App ترکیبی و اتصال دامنه در [`docs/liara-deployment.md`](docs/liara-deployment.md) آمده است.

## حریم خصوصی

این نسخه فقط `device_health` و `selected_notification_metadata` را پشتیبانی می‌کند. اعلان‌ها به‌صورت پیش‌فرض خاموش‌اند و برای هر گوشی به رضایت مستقل، Notification Access سیستم، انتخاب محلی برنامه‌ها و allowlist مالک نیاز دارند. موقعیت مکانی، inventory برنامه‌ها، فایل‌ها، مخاطبین، SMS، تماس، ضبط، محتوای خصوصی پیام/اعلان، دوربین و میکروفون خارج از scope هستند؛ مجوز Android آن‌ها درخواست نمی‌شود و مسیرهای API محصول برای آن‌ها غیرفعال‌اند. هیچ دسترسی مخفی، دور زدن مجوز Android یا اجرای پنهانی وجود ندارد.

## وضعیت استقرار

Liara App با نام `mobile-tracker` فعال است و از داخل کانتینر به PostgreSQL سرویس `theglobalinformationnetwork` متصل می‌شود. ledger تولیدی فعلاً تا migration `0013_fcm_device_tokens.sql` پیش رفته و migrationهای 0014 تا 0016 هنوز ثبت نشده‌اند؛ تصویر مستقر نیز قدیمی‌تر از readiness فعلی سورس است. پیش از اجرای migrationها باید از دیتابیس خصوصی backup معتبر تهیه شود. Docker Engine محلی موجود نیست و build باید از remote builder لیارا انجام شود. APK انتشار نیز تا ارائه keystore خصوصی موجود و تنظیم URL امن `/v1` ساخته نمی‌شود. جزئیات و شواهد در [`docs/implementation-status.md`](docs/implementation-status.md) ثبت شده‌اند.

# استقرار Mobile Tracker روی Liara

این نسخه با یک Docker App به نام `mobile-tracker` و یک PostgreSQL اجرا می‌شود. در همان کانتینر، supervisor دو پردازش مستقل API/وب و Worker را مدیریت می‌کند؛ برای Worker برنامه دوم لازم نیست.

## سرویس‌های موردنیاز

1. یک PostgreSQL در Liara بسازید و برای Mobile Tracker دیتابیس و ترجیحاً کاربر اختصاصی با حداقل دسترسی لازم در نظر بگیرید.
2. یک Docker App با نام `mobile-tracker` برای API، پنل وب و پردازش پس‌زمینه بسازید؛ فقط پورت HTTP برنامه (معمولاً 3000) را در Liara تنظیم کنید.
3. App و PostgreSQL باید در Region سازگار و شبکه‌ای باشند که اتصال خصوصی دیتابیس از کانتینر App ممکن باشد.

## متغیرهای محیطی برنامه اصلی

این متغیرها را در تنظیمات محیطی برنامه اصلی قرار دهید:

| متغیر | مقدار |
|---|---|
| `DATABASE_URL` | آدرس اتصال PostgreSQL لیارا؛ فقط سمت سرور |
| `DATABASE_SSL` | برای endpoint عمومی/دارای TLS: `require`؛ برای endpoint خصوصی Liara که TLS را پشتیبانی نمی‌کند: `disable` فقط همراه `DATABASE_PRIVATE_NETWORK=true` |
| `DATABASE_PRIVATE_NETWORK` | فقط برای endpoint خصوصی واقعی که نام DNS تک‌برچسبی آن در شبکه خصوصی به IP خصوصی resolve می‌شود: `true`؛ برای endpoint عمومی تنظیم نشود |
| `AUTH_JWT_SECRET` | راز تصادفی حداقل ۳۲ کاراکتری |
| `AUTH_JWT_ISSUER` | شناسه صادرکننده دلخواه و ثابت |
| `AUTH_JWT_AUDIENCE` | شناسه API دلخواه و ثابت |
| `AUTH_JWT_MAX_TTL_SECONDS` | `900` |
| `WEB_ORIGIN` | مبدأ دقیق HTTPS پنل خصوصی؛ مقدار نمونه `https://tracker.example.com` است و باید پس از شناسایی دامنه واقعی سایت جایگزین شود |
| `OWNER_USERNAME` | نام کاربری خصوصی شما |
| `OWNER_PASSWORD_HASH` | خروجی اسکریپت ساخت هش رمز عبور |
| `OWNER_USER_ID` | همان شناسه‌ای که برای مالک اولیه در دیتابیس ثبت می‌کنید |
| `OWNER_ACCOUNT_ID` | UUID حساب مالک در دیتابیس |
| `DEVICE_CONSENT_VERSION` | `device-consent-v1` |
| `OWNER_GRANT_VERSION` | `owner-grant-v1` |
| `FIREBASE_SERVICE_ACCOUNT_JSON` | JSON حساب سرویس Firebase با دسترسی محدود Firebase Cloud Messaging؛ فقط secret سمت سرور |
| `FCM_TOKEN_ENCRYPTION_KEY` | کلید تصادفی ۳۲ بایتی Base64 برای رمزنگاری AES-256-GCM توکن‌های دستگاه |

## راه‌اندازی Firebase Cloud Messaging

1. در [Firebase Console](https://console.firebase.google.com/) یک Project بسازید و Android app را با package name دقیق `dev.mobiletracker.companion` به آن اضافه کنید. فایل `google-services.json` همان Android app را در مسیر `android/app/google-services.json` قرار دهید. Google Services Gradle plugin مقدارهای Firebase را هنگام build از همین فایل تولید می‌کند؛ فایل باید متعلق به همین package name باشد.
2. در Google Cloud همان پروژه، Firebase Cloud Messaging API را فعال کنید. یک service account اختصاصی با حداقل مجوز ارسال پیام FCM بسازید و JSON key آن را فقط در متغیر `FIREBASE_SERVICE_ACCOUNT_JSON` برنامه `mobile-tracker` در Liara قرار دهید. این JSON را در workspace، Git، APK یا چت قرار ندهید.
3. برای `FCM_TOKEN_ENCRYPTION_KEY` یک کلید تصادفی ۳۲ بایتی Base64 بسازید و مستقیماً در Liara ثبت کنید؛ این کلید برای رمزنگاری توکن ثبت‌نام هر دستگاه در PostgreSQL است و باید مستقل از service-account key باشد.
4. اپ را با پیکربندی Firebase موجود در `google-services.json` بسازید:

```powershell
cd 'D:\hirmand\my mobile tracker'
.\gradlew.bat :android:app:assembleDebug `
  -PmobileTrackerApiBaseUrl=https://mobile-tracker.liara.run/v1
```

پس از نصب APK و ورود مجدد/اتصال دستگاه، اپ توکن FCM را با اعتبارنامه اختصاصی همان دستگاه ثبت می‌کند. سرور توکن را با AES-256-GCM رمز می‌کند و فقط هنگام درخواست «همگام‌سازی همین حالا» فرمان data-only می‌فرستد. پیام شامل اطلاعات باتری، مدل، موقعیت یا داده شخصی نیست. دریافت و اجرای پیام تضمین زمانی ندارد؛ اینترنت، Google Play Services، Doze و Force Stop می‌توانند تحویل یا اجرا را عقب بیندازند. اگر Firebase تنظیم نشده باشد، درخواست دستی همچنان به‌صورت durable روی سرور ثبت می‌شود و در اجرای بعدی JobScheduler بررسی خواهد شد.

`PORT` را Liara برای برنامه روی پورت HTTP تنظیم می‌کند. در production اتصال TLS با اعتبارسنجی گواهی پیش‌فرض است. استثنا فقط برای اتصال خصوصی داخل شبکه Liara است: اگر endpoint خصوصی واقعی به IP خصوصی resolve می‌شود و خود PostgreSQL TLS را پشتیبانی نمی‌کند، `DATABASE_SSL=disable` را فقط همراه `DATABASE_PRIVATE_NETWORK=true` تنظیم کنید. برنامه این استثنا را فقط برای hostname داخلی تک‌برچسبی می‌پذیرد؛ hostname عمومی، IP مستقیم و `localhost` رد می‌شوند. از `no-verify` استفاده نکنید. هیچ‌یک از رمزها، `DATABASE_URL` یا `AUTH_JWT_SECRET` نباید در فایل‌های وب، APK یا مخزن Git قرار بگیرند.

## ساخت حساب خصوصی و هش رمز

ابتدا یک UUID برای حساب انتخاب کنید و یک شناسه ثابت برای مالک تعیین کنید. پس از اجرای migrationها، مالک اولیه را یک بار ثبت کنید:

```powershell
$env:BOOTSTRAP_ACCOUNT_ID = 'UUID-حساب-شما'
$env:BOOTSTRAP_OWNER_SUBJECT = 'mobile-tracker-owner'
$env:BOOTSTRAP_ACCOUNT_NAME = 'Mobile Tracker'
cd 'D:\hirmand\my mobile tracker\server'
npm.cmd run db:bootstrap-owner
```

برای ساخت هش رمز، این فرمان را اجرا کنید. رمز در ورودی تعاملی دریافت می‌شود و در ترمینال نمایش داده نمی‌شود:

```powershell
cd 'D:\hirmand\my mobile tracker\server'
npm.cmd run auth:hash-owner-password
```

خروجی `scrypt$...` را در `OWNER_PASSWORD_HASH` تنظیم کنید. مقدار `OWNER_USER_ID` باید دقیقاً `mobile-tracker-owner` و `OWNER_ACCOUNT_ID` باید همان UUID مرحله قبل باشد. رمز اصلی را در Liara ذخیره نکنید.

## migration دیتابیس

پیش از migration زنده، از دیتابیس نسخه پشتیبان provider-native بگیرید و موفقیت/زمان آن را در Liara Console تأیید کنید. وضعیت read-only فعلی دیتابیس تولیدی: ۱۳ migration تا `0013_fcm_device_tokens.sql` ثبت شده و 0014، 0015 و 0016 باقی مانده‌اند. در این نشست backup موجودی پیدا نشد و دستور CLI ساخت backup به‌دلیل private-only بودن endpoint از workstation قابل اجرا نبود؛ برای این کار دسترسی عمومی دیتابیس را باز نکنید.

```powershell
cd 'D:\hirmand\my mobile tracker\server'
npm.cmd ci
npm.cmd run db:check
npm.cmd run db:migrate
```

اگر endpoint دیتابیس فقط در شبکه خصوصی Liara قابل دسترسی است، این فرمان‌ها باید از یک محیط داخل همان شبکه اجرا شوند. migration به‌صورت خودکار هنگام شروع برنامه اجرا نمی‌شود. در وضعیت فعلی، تصویر مستقر قدیمی است و migrationهای 0014–0016 را در خود ندارد؛ بنابراین ابتدا تصویر جدید را با Dockerfile فعلی deploy کنید و سپس migration را از shell همان App اجرا کنید.

## استقرار Docker

پس از اتصال App به source حاوی همین workspace و تعیین Dockerfile زیر، از ریشه پروژه deploy کنید:

```powershell
liara deploy --path . --platform docker --app mobile-tracker --port 3000 --dockerfile server/Dockerfile
```

Supervisor متغیرهای محرمانه ورود مالک را فقط به پردازش API و متغیرهای Object Storage را فقط به پردازش Worker می‌دهد. Worker به `OWNER_*`، `AUTH_JWT_*` یا `WEB_ORIGIN` نیاز ندارد. هر دو پردازش از `DATABASE_URL` و `DATABASE_SSL` مشترک استفاده می‌کنند. `WORKER_POLL_INTERVAL_MS` اختیاری است و پیش‌فرض آن 1500 میلی‌ثانیه است. Worker پورت عمومی جداگانه ندارد. Docker healthcheck از `/healthz` برای liveness استفاده می‌کند تا اولین استقرار پیش از migration هم قابل انجام باشد؛ پس از migration و bootstrap مالک باید `/readyz` را جداگانه با پاسخ 200 تأیید کنید. در 2026-11-28 نسخه `v17` از SHA `fcb2c2753e14016e9a51ee40c8b4d9a8e7ece9b9` با remote builder لیارا deploy شد؛ صفحات `/`، `/features`، `/help`، `/about`، `/dashboard` و assetهای محلی پاسخ 200 دارند. تا قبل از migrationهای 0014–0016، پاسخ `/readyz` عمداً 503 و Worker در وضعیت `schema_migrations_pending` می‌ماند.

پس از deploy تصویر جدید، migrationها را در کانتینر متصل به شبکه خصوصی اجرا کنید:

```powershell
liara app shell --app mobile-tracker --command 'node db/migrate.mjs'
```

این فرمان را فقط پس از backup معتبر اجرا کنید. readiness نسخه فعلی تا ثبت همه ۱۶ migration از `0001` تا `0016`، وجود تمام ۲۵ رابطه موردنیاز Worker و عضویت فعال مالک 503 می‌دهد؛ پاسخ 200 تصویر قبلی را معتبر ندانید، چون ledger کامل را بررسی نمی‌کند. پس از migration، `/readyz`، ورود مالک و ورود admin/reader را آزمایش کنید. در Liara فعلاً فقط App ترکیبی `mobile-tracker` فعال است؛ `liara.worker.json` و `server/Dockerfile.worker` تنظیمات قدیمی split-worker هستند و نباید به‌عنوان برنامه دوم deploy شوند.

## اتصال به سایت فعلی

صفحات عمومی در `/`، `/features`، `/help` و `/about` و پنل خصوصی در `/dashboard` ارائه می‌شوند؛ API نیز از همان مبدأ و زیر `/v1` در دسترس است. اگر این برنامه باید زیر دامنه‌ای مانند `tracker.<your-domain>` منتشر شود، دامنه واقعی و تنظیمات سایت اصلی باید جداگانه بررسی شوند. این نام فقط مثال است و هنوز هیچ DNS/Cloudflare یا Liara custom domain پیکربندی نشده است؛ مقصد CNAME/A را فقط از پنل Liara دریافت و پس از تأیید دامنه واقعی ثبت کنید. اتصال زیرمسیر فقط پس از بررسی reverse proxy انجام شود؛ proxy باید صفحه و `/v1` را به برنامه هدایت کند و cookie path و origin را حفظ کند. هیچ تغییری در DNS یا سایت اصلی در این workspace انجام نشده است.

## بررسی بعد از استقرار

- `GET /healthz` باید پاسخ 200 بدهد و فقط liveness پردازش HTTP را نشان می‌دهد.
- `GET /readyz` فقط پس از آماده بودن دیتابیس/schema، تنظیمات کامل ورود خصوصی/JWT، مبدأ HTTPS production و عضویت فعال مالک پاسخ 200 می‌دهد؛ خطای آماده‌نبودن جزئیات secret را افشا نمی‌کند.
- ورود وب را با نام کاربری و رمز عبور آزمایش کنید.
- اپ اندروید باید با همان حساب وارد شود و یک device مستقل بسازد.
- بعد از فعال‌سازی رضایت سلامت دستگاه، اولین heartbeat باید در پنل دیده شود.
- برای مشاهده وضعیت آنلاین، آخرین heartbeat باید تازه باشد؛ زمان اجرای JobScheduler در Android ممکن است به‌دلیل Doze و سیاست سازنده گوشی عقب بیفتد.

Object Storage، ClamAV و قابلیت‌های فایل برای نسخه Mobile Tracker لازم نیستند و تا زمان پیکربندی کامل آن‌ها غیرفعال می‌مانند.

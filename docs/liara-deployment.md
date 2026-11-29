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
| `DATABASE_PRIVATE_NETWORK` | فقط برای endpoint خصوصی تک‌برچسبی که در شبکه Liara به IP خصوصی resolve می‌شود: `true`؛ runtime تمام پاسخ‌های DNS را بررسی و هر IP عمومی/غیرخصوصی را رد می‌کند؛ برای endpoint عمومی تنظیم نشود |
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
| `DEVICE_PRIVACY_NOTICE_VERSION` | `privacy-notice-v3` |
| `DEVICE_PRIVACY_CONTROLLER_NAME` | نام حقوقی تأییدشده کنترل‌کننده داده؛ تا دریافت از مالک خالی بماند |
| `DEVICE_PRIVACY_CONTACT` | کانال تماس حریم خصوصی تأییدشده؛ تا دریافت از مالک خالی بماند |
| `DEVICE_DATA_PROCESSOR_NAME` | نام حقوقی پردازشگر تأییدشده؛ تا دریافت از مالک خالی بماند |
| `DEVICE_DATA_REGION` | منطقه واقعی پردازش داده؛ تا تأیید زیرساخت خالی بماند |
| `DEVICE_BACKUP_RETENTION` | مدت نگهداری backup تأییدشده توسط مالک/Provider |
| `DEVICE_AUDIT_RETENTION` | مدت نگهداری audit تأییدشده توسط مالک |
| `DEVICE_NOTIFICATION_APPROVED_PACKAGES` | فهرست خالی تا تأیید کتبی package IDهای کاری توسط مالک؛ مقدار نمونه وارد نکنید |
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

`PORT` را Liara برای برنامه روی پورت HTTP تنظیم می‌کند. در production اتصال TLS با اعتبارسنجی گواهی پیش‌فرض است. استثنا فقط برای اتصال خصوصی داخل شبکه Liara است: اگر endpoint خصوصی واقعی TLS را پشتیبانی نمی‌کند، `DATABASE_SSL=disable` را فقط همراه `DATABASE_PRIVATE_NETWORK=true` تنظیم کنید. کد علاوه بر الزام hostname تک‌برچسبی غیر-IP و غیر-localhost، پیش از هر اتصال DNS را resolve می‌کند و فقط وقتی اجازه اتصال می‌دهد که تمام پاسخ‌های A/AAAA در محدوده RFC1918 یا IPv6 Unique-Local باشند؛ اگر DNS خالی، ناموفق یا شامل حتی یک IP عمومی باشد، اتصال رد می‌شود. با این حال مالکیت endpoint و خصوصی‌بودن شبکه را در پنل Liara نیز تأیید کنید؛ در صورت هرگونه ابهام TLS را روشن نگه دارید. hostname عمومی، IP مستقیم و `localhost` رد می‌شوند. از `no-verify` استفاده نکنید. هیچ‌یک از رمزها، `DATABASE_URL` یا `AUTH_JWT_SECRET` نباید در فایل‌های وب، APK یا مخزن Git قرار بگیرند.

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

پیش از هر migration زنده، backup provider-native بسازید و قابلیت بازیابی آن را با restore واقعی به یک مقصد جداگانه اثبات کنید. آخرین بررسی read-only در 2026-11-29: `/healthz=200`، `/readyz=503` با `schema_migrations_pending` و Backup inventory برابر `[]` بود. ledger واقعی با یک `BEGIN READ ONLY` از shell کانتینر و فقط ستون‌های version/checksum/applied_at خوانده شد: **۱۳ migration از 0001 تا 0013 ثبت شده‌اند و SHA-256 هر ۱۳ مورد با blob متناظر Git در mainline یکسان است؛ migrationهای 0014 تا 0018 ثبت نشده‌اند و پنج migration pending هستند.** inventory read-only اشیای schema نیز یک relation مفقود (`account_member_credentials`)، شش ستون مفقود (`devices.privacy_notice_version`, `devices.privacy_notice_accepted_at`, `devices.asset_code`, و سه ستون `notification_metadata_events.app_label`, `notification_key_hash`, `status`) و دو index مفقود (`notification_metadata_key_idx`, `notification_metadata_package_time_idx`) را نشان داد؛ سه constraint موردنیاز readiness موجود و معتبر بودند. این کمبودها با migrationهای 0014–0018 متناظرند و علت schema readiness را مستقل از صرفاً markerهای ledger تأیید می‌کنند. source فعلی API و worker readiness را فقط زمانی آماده می‌داند که **تمام نسخه‌ها و SHA-256های ledger دقیقاً با manifest مرتب‌شدهٔ migrationهای source برابر باشند**؛ ردیف مفقود، checksum drift یا ردیف اضافی همگی readiness را fail می‌کنند. هیچ migration اجرا نشد. در runtime، `DEVICE_PRIVACY_NOTICE_VERSION` تنظیم نشده است؛ فایل مستقر `http/server.mjs` مقدار پیش‌فرض v2 دارد و SHA-256 آن `8c42a237ee4f375dca26b13b3a72d337f6a4ea3c385454435c0f2b8cc601498b` است، درحالی‌که همین فایل در mainline برابر `3ad26e6a16044151823ef4b131629a8eecd551f7ca6e153ce5eb1e3c1a499820` است. بنابراین mismatch نسخه ناشی از image/source قدیمی مستقر است، نه override متغیر محیطی؛ شناسه commit دقیق image از env runtime قابل استخراج نبود. source فعلی v3 را لازم می‌داند. شش متغیر disclosure مربوط به controller/contact/processor/region/backup-retention/audit-retention همگی unset هستند؛ پاسخ runtime قدیمی فقط `requiredVersion` برمی‌گرداند و disclosure را ارائه نمی‌کند. همچنین approved package count برابر صفر و جدول DB allowlist دارای صفر ردیف و صفر allowlist غیرخالی است؛ ingestion اعلان‌ها در وضعیت فعلی default-deny می‌ماند. راهنمای CLI فرمان‌های create/list/download را نشان می‌دهد؛ فرمان `liara db restore` در CLI نصب‌شده وجود ندارد. بااین‌حال، راهنمای رسمی [بازیابی فایل پشتیبان در Liara Console](https://docs.liara.ir/dbaas/restore-using-console/) امکان ساخت **دیتابیس جدید مقصد** از backup انتخابی را توضیح می‌دهد: از بخش پشتیبان‌گیری دیتابیس مبدأ، آیکون بازیابی backup را انتخاب کنید، مشخصات دیتابیس جدید را وارد کنید و «راه‌اندازی و نصب دیتابیس» را بزنید. این قابلیت، CLI restore نیست و به‌تنهایی restore proof محسوب نمی‌شود؛ مقصد جداگانه باید واقعاً ساخته و سلامت/داده‌های بازیابی‌شده بررسی شوند. در این مأموریت backup ایجاد یا دانلود نشد و restore proof نیز انجام نشده است. برای این کار دسترسی عمومی دیتابیس را باز نکنید.

```powershell
cd 'D:\hirmand\my mobile tracker\server'
npm.cmd ci
npm.cmd run db:check
npm.cmd run db:migrate
```

اگر endpoint دیتابیس فقط در شبکه خصوصی Liara قابل دسترسی است، این فرمان‌ها باید از یک محیط داخل همان شبکه اجرا شوند. migration به‌صورت خودکار هنگام شروع برنامه اجرا نمی‌شود. روی image فعلی، `liara app shell` به‌طور پیش‌فرض `/bin/bash` را اجرا می‌کند، اما این image bash ندارد؛ برای shell از `liara app shell --app <APP_NAME> --command /bin/sh` استفاده کنید و سپس فرمان مجاز را در همان shell اجرا کنید. وضعیت فعلی runtime با source یکسان/به‌روز نیست: image قدیمی v2 را پیش‌فرض می‌کند، درحالی‌که source فعلی v3 است؛ پنج migration 0014–0018 نیز pending هستند. تا زمان backup قابل‌بازیابی، restore proof، disclosure واقعی و تأیید owner هیچ deploy یا migration انجام ندهید.

### رویه اجرایی Backup، Restore مستقل و اثبات بازیابی

این رویه فقط برای مالک/اپراتور مجاز است و اجرای آن در وضعیت فعلی تأیید نشده است. ابتدا نام و شناسه دیتابیس مبدأ را از Liara Console با نام واقعی Production تطبیق دهید؛ در این محیط نام مشاهده‌شده `theglobalinformationnetwork` است. هیچ‌گاه از دیتابیس staging یا restore به‌عنوان مبدأ Production استفاده نکنید.

**۱) ساخت و ثبت Backup provider-native:** پس از تأیید کتبی مالک، با حساب/تیم درست Liara وارد CLI شوید و فقط این فرمان را اجرا کنید:

```powershell
liara db backup create -n theglobalinformationnetwork
liara db backup list -n theglobalinformationnetwork -x --output json
```

شناسه backup، زمان ایجاد، وضعیت نهایی، اندازه و شناسه دیتابیس مبدأ را در evidence محدوددسترسی ثبت کنید. اگر backup هنوز در فهرست ظاهر نشده یا وضعیت نهایی/موفق آن روشن نیست، ادامه ندهید. `create` فقط درخواست ساخت backup است؛ موفقیت فرمان به‌تنهایی اثبات قابل‌بازیابی بودن آن نیست.

**کنترل read-only ledger مبدأ پیش از هر تصمیم مهاجرت:** از SQL Console یا نشست مجاز PostgreSQL در شبکه خصوصی، فقط query زیر را اجرا کنید؛ خروجی آن باید فقط metadata migration باشد و هیچ داده حساب/دستگاه را نخواند:

```sql
BEGIN READ ONLY;
SELECT version, checksum, applied_at
FROM devicecontrol.schema_migrations
ORDER BY version;
ROLLBACK;
```

در checkout تمیز mainline، checksum مورد انتظار هر migration را با همان SHA-256 محاسبه کنید:

```powershell
Get-ChildItem -LiteralPath 'D:\hirmand\my mobile tracker-mainline\server\db\migrations' -Filter '*.sql' -File |
  Sort-Object Name |
  ForEach-Object {
    [pscustomobject]@{
      Version = $_.BaseName.Substring(0,4)
      Checksum = (Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLowerInvariant()
    }
  } | Format-Table -AutoSize
```

برای هر نسخه، وجود ردیف در ledger و برابری دقیق checksum را بررسی کنید؛ نسخه مفقود یعنی migration pending و checksum متفاوت یعنی drift. migrationهای موجود را ویرایش یا دوباره اجرا نکنید. اگر ledger table قابل query نیست یا نام/ساختار آن با این query فرق دارد، نتیجه را نامشخص ثبت کنید و هیچ deploy/migration انجام ندهید.

**۲) دریافت اختیاری فایل و کنترل صحت آن:** فقط اگر مالک اجازه نگهداری نسخه محلی داده حساس را داده است، فایل را در volume رمزگذاری‌شده و محدوددسترسی ذخیره کنید. شناسه واقعی backup را از خروجی مرحله قبل جایگزین کنید:

```powershell
$backupDirectory = 'D:\secure-backups\mobile-tracker'
New-Item -ItemType Directory -Force -Path $backupDirectory | Out-Null
$backupId = '<BACKUP_ID_FROM_LIARA>'
$backupFile = Join-Path $backupDirectory ("mobile-tracker-$backupId.dump")
liara db backup download -n theglobalinformationnetwork -b $backupId -o $backupFile
Get-Item -LiteralPath $backupFile | Select-Object FullName,Length,LastWriteTime
Get-FileHash -LiteralPath $backupFile -Algorithm SHA256
```

اندازه غیرصفر و SHA-256 را ثبت کنید؛ hash فقط ثبات فایل دانلودشده را نشان می‌دهد و جایگزین restore proof نیست. فایل backup را در Git، workspace، APK، issue یا چت قرار ندهید. اگر دانلود محلی مجاز نیست، فقط metadata provider-native را نگه دارید و restore را از همان backup داخل Console انجام دهید.

**۳) Restore به مقصد کاملاً مستقل در Liara Console:** طبق [راهنمای Restore با Console لیارا](https://docs.liara.ir/dbaas/restore-using-console/)، در صفحه دیتابیس مبدأ به بخش Backup بروید، backup دقیق و تأییدشده را انتخاب و عملیات Restore را آغاز کنید؛ در فرم، یک دیتابیس جدید با نام یکتا مانند `mobile-tracker-restore-YYYYMMDD` بسازید. مقصد باید مستقل از مبدأ باشد، در شبکه خصوصی و region سازگار با محیط اعتبارسنجی قرار گیرد و credential جداگانه داشته باشد. اگر Console امکان انتخاب مقصد جدید نمی‌دهد یا فقط overwrite مبدأ را پیشنهاد می‌کند، لغو کنید؛ Production هرگز مقصد Restore نباشد. Restore در Console قابلیت جدا از CLI است؛ نبود `liara db restore` در CLI به معنی نبود این قابلیت نیست.

**۴) اعتبارسنجی فقط‌خواندنی مقصد Restore:** پس از تکمیل Restore، اتصال را از یک محیط مجاز داخل شبکه خصوصی برقرار کنید. رمز را در prompt وارد کنید، نه در command history. تراکنش زیر باید فقط روی دیتابیس مقصد جدید و با `READ ONLY` اجرا شود:

```powershell
psql "host=<RESTORE_HOST> dbname=<RESTORE_DATABASE> user=<RESTORE_USER> sslmode=require" -W -v ON_ERROR_STOP=1 -c "BEGIN READ ONLY; SELECT current_database(); SELECT version, checksum, applied_at FROM devicecontrol.schema_migrations ORDER BY version; SELECT count(*) AS accounts FROM devicecontrol.accounts; SELECT count(*) AS devices FROM devicecontrol.devices; SELECT conname FROM pg_constraint WHERE connamespace='devicecontrol'::regnamespace AND NOT convalidated; ROLLBACK;"
```

اگر endpoint خصوصیِ تأییدشده TLS ندارد، فقط طبق سیاست اتصال خصوصی همین سند `sslmode=disable` را در محیط خصوصی استفاده کنید. نتیجه را با baseline فقط‌خواندنیِ ثبت‌شده برای همان backup مقایسه کنید: نام دیتابیس باید مقصد جدید باشد، ledger باید کامل و مرتب باشد، شمارش حساب/دستگاه باید با snapshot سازگار باشد و constraint اعتبارسنجی‌نشده غیرمنتظره نباید باقی مانده باشد. سپس در یک App آزمایشی مستقل که فقط به همین مقصد متصل است `/healthz=200` و `/readyz=200` را بررسی کنید؛ `readyz` علاوه بر DB به disclosure و مالک فعال معتبر نیاز دارد. اگر هر بررسی ناموفق یا غیرقابل‌تطبیق است، Restore را موفق اعلام نکنید و هیچ اتصال Production را تغییر ندهید.

**۵) Rollback:** قبل از هر انتشار مجاز، SHA/image فعلی App، شناسه Deployment، نام دیتابیس متصل و نسخه‌های migration را ثبت کنید. برای خطای صرفاً برنامه‌ای، از Deployment history در Liara Console به آخرین image موفق برگردید، اما فقط اگر آن image با schema فعلی سازگار است. migrationها را خودکار down نکنید. اگر ناسازگاری schema یا خرابی داده مطرح شد، به‌جای overwrite کردن DB مبدأ، backup را دوباره به یک دیتابیس جدید و مستقل Restore کنید، اعتبارسنجی مرحله ۴ را تکرار کنید و فقط با تأیید جداگانه مالک و برنامه rollback، مقصد مورد استفاده محیط غیرتولیدی را تغییر دهید. هیچ فرمانی در این runbook مجوز تغییر Production یا دورزدن readiness نیست.

**۶) Cleanup کنترل‌شده:** تا پایان بررسی، backup اصلی و evidence مربوط به شناسه/زمان/hash را طبق retention مصوب حفظ کنید. پس از تأیید کتبی مالک و ثبت نتیجه QA، ابتدا App آزمایشی را متوقف/از مقصد Restore جدا کنید، سپس نام و شناسه دیتابیس Restore را دوباره در Console تطبیق دهید و فقط همان دیتابیس موقت را حذف کنید. منابع staging (App، DB، bucket و دامنه) جداگانه و فقط پس از تأیید مالک پاک شوند. backup مبدأ Production، دیتابیس مبدأ، فایل‌های evidence، APK، screenshot، log، patch یا worktree توسعه جزو cleanup staging نیستند و حذف نمی‌شوند.

## استقرار Docker

در محیط محلی فعلی Docker CLI/Engine در دسترس نیست؛ بنابراین build محلی image انجام نشده است. پیکربندی و build context با آزمون `server/test/docker-context.test.mjs` و بررسی ایستای Dockerfile اعتبارسنجی می‌شوند، اما این جایگزین image build واقعی نیست. از remote build در Liara برای دور زدن این محدودیت استفاده نکنید: تا وقتی backup معتبر PostgreSQL به‌صورت provider-native در Liara Console تأیید نشده، deploy و migration production ممنوع است. برای build محلی پس از نصب Docker Engine، راهنمای [Docker](./docker-deployment.md) را ببینید.

## محیط staging

تا آخرین بررسی read-only در 2026-11-29، `liara app list --output json` فقط App فعال `mobile-tracker` و `liara db list --output json` فقط دیتابیس PostgreSQL با نام `theglobalinformationnetwork` را نشان داد؛ بنابراین **هیچ Liara App/DB جداگانه‌ای برای staging تأیید نشده است**. دامنهٔ `mobile-tracker.liara.run` محیط Production شناخته‌شده است و نباید staging فرض شود. قبل از ساخت staging، owner باید نام App، دیتابیس مستقل، دامنه و بودجه را تأیید کند. staging نباید به دیتابیس، secretها یا Object Storage تولیدی متصل شود. تمام آزمون‌های staging فقط با حساب‌ها و دستگاه‌های synthetic انجام شوند؛ **هیچ دادهٔ واقعی کارمند وارد staging نشود**. Firebase/FCM تا تحویل پیکربندی معتبر محلی غیرفعال می‌ماند و allowlist فرادادهٔ اعلان خالی است.

گیت‌های staging: build واقعی Docker، deploy به App مستقل، migration فقط روی دیتابیس staging، `/healthz=200`، `/readyz=200`، privacy notice v3، ورود owner/admin/reader مصنوعی، ثبت حداقل ده دستگاه synthetic، آزمون consent revoke/regrant و تأیید عدم انتقال داده به Production. موفقیت staging به‌تنهایی مجوز Production نیست.

### طرح اجرایی مستقل (آماده‌سازی، نه مجوز ایجاد منابع)

نام‌های پیشنهادی زیر صرفاً placeholder هستند و تا تأیید مالک نباید ساخته شوند:

| منبع | نام پیشنهادی | جداسازی الزامی |
|---|---|---|
| Docker App | `mobile-tracker-staging` | برنامه و دامنه staging مستقل؛ هرگز از `mobile-tracker.liara.run` استفاده نشود |
| PostgreSQL | `mobile-tracker-staging-db` | دیتابیس و credential مستقل؛ فقط شبکه خصوصی App staging |
| Object Storage | غیرفعال | فایل‌ها در نسخه فعلی لازم نیستند؛ در صورت نیاز آینده، bucket و کلید مستقل staging |

**Region:** جدول قیمت عمومی Liara می‌گوید موقعیت پلن‌ها ایران است، اما شهر/دیتاسنتر دقیق یا انتخاب region برای این App و DB را مشخص نمی‌کند. بنابراین محل پردازش دقیق و امکان انتخاب یک region یکسان در Console هنوز تأیید نشده است. پیش از ساخت، مالک باید محل پردازش مورد قبول را با Liara و الزامات سازمانی تطبیق دهد؛ region یا residency را حدس نزنید. [جدول رسمی قیمت Liara](https://mail.liara.ir/pricing/) (بازبینی 2026-11-29).

**پیکربندی شروع و برآورد هزینه (بازبینی قیمت رسمی در 2026-11-29):** برای staging کم‌مصرف، نقطه شروع پیشنهادی App پلن PaaS «مریخ» (۱ GB RAM، ۱ CPU، ۱۰ GB SSD؛ **1,300,000 تومان ماهانه / 1,805 تومان ساعتی**) و PostgreSQL پلن DBaaS «زمین» (۰٫۵۱۲ GB RAM، ۰٫۵ CPU، ۵ GB SSD؛ **750,000 تومان ماهانه / 1,041 تومان ساعتی**) است. جمع پایه **2,050,000 تومان در ماه** (تقریباً **2,846 تومان در ساعت** یا 30 روز کامل) است. اگر IPv4 جداگانه لازم باشد، **300,000 تومان ماهانه** اضافه می‌شود و جمع به **2,350,000 تومان در ماه** می‌رسد. دانلود ترافیک **2,500 تومان به‌ازای هر GB** و آپلود رایگان است. این برآورد از جدول عمومی رسمی است، نه پیش‌فاکتور؛ پیش از خرید، پلن/منابع قابل انتخاب و قیمت نهایی را در Console دوباره بررسی کنید. Object Storage، مالیات/هزینه‌های احتمالی دیگر و مصرف دانلود بیش از این مبلغ لحاظ نشده‌اند. برای محیط کوتاه‌مدت، خاموش/حذف‌کردن منابع فقط طبق تأیید مالک و سیاست نگهداری انجام شود. [جدول رسمی قیمت Liara](https://liara.ir/pricing/).

**Secrets و داده:** تمام مقادیر زیر باید مختص staging تولید شوند؛ هیچ مقدار Production را کپی نکنید:

- `DATABASE_URL` به PostgreSQL مستقل staging؛ تنظیم TLS مطابق endpoint خصوصی/عمومی همان DB و بدون public exposure.
- `AUTH_JWT_SECRET` تصادفی مستقل، `AUTH_JWT_ISSUER` و `AUTH_JWT_AUDIENCE` مجزا، و `WEB_ORIGIN` برابر مبدأ HTTPS واقعی staging.
- `OWNER_USERNAME`، `OWNER_PASSWORD_HASH`، `OWNER_USER_ID` و `OWNER_ACCOUNT_ID` فقط برای حساب آزمایشی synthetic.
- نسخه‌های consent/grant/privacy با قرارداد source جاری (`device-consent-v1`، `owner-grant-v1` و `privacy-notice-v3`). disclosureهای controller/contact/processor/region/retention باید مقادیر تأییدشده و صادقانه داشته باشند؛ مقدار ساختگی یا Production را جایگزین نکنید. تا فراهم‌شدن آن‌ها `/readyz` باید fail-closed بماند.
- `DEVICE_NOTIFICATION_APPROVED_PACKAGES` خالی؛ Firebase service account، کلید رمزنگاری FCM و `google-services.json` لازم نیستند و نباید به staging اضافه شوند. هیچ telemetry یا capability جدیدی فعال نشود.

**ترتیب اجرا پس از مجوز صریح منابع و تأیید region/budget/owner:**

1. در Liara Console، App و PostgreSQL مستقل با نام‌های تأییدشده بسازید؛ DB را private نگه دارید و اتصال App به همان DB را تأیید کنید.
2. secrets بالا را جداگانه در App staging تنظیم کنید؛ قبل از deploy مقدارهای Production را export/copy نکنید. دامنه HTTPS staging را از Console دریافت و همان را در `WEB_ORIGIN` قرار دهید.
3. فقط commit تأییدشده‌ای را که Backend/Web/Android CI آن موفق است، با Dockerfile ترکیبی فعلی deploy کنید:

   ```powershell
   liara deploy --path . --platform docker --app mobile-tracker-staging --port 3000 --dockerfile server/Dockerfile
   ```

4. migration فقط در App staging و روی DB staging اجرا شود؛ دستور زیر نمونهٔ مسیر shell مستندشده است و نباید با App/DB تولیدی اجرا شود:

   ```powershell
   liara app shell --app mobile-tracker-staging --command /bin/sh
   # سپس داخل shell همان App staging:
   node db/migrate.mjs
   ```

5. `/healthz` را برای liveness و `/readyz` را جداگانه برای readiness بررسی کنید. ادامهٔ QA فقط با `/readyz=200`، تمام ۱۸ migration marker، privacy v3 و disclosure/owner config تأییدشده مجاز است. سپس owner/admin/reader آزمایشی و حداقل ده دستگاه synthetic بسازید و consent revoke/regrant، pause/unlink، sync و عدم اختلاط با Production را بررسی کنید.

**Rollback:** در صورت مشکل نسخه، از تاریخچه Deployments در Liara Console به آخرین نسخه موفق staging برگردید؛ امکان بازگشت نسخه در امکانات PaaS اعلام شده است. این rollback فقط برای App است. migrationها را به‌صورت خودکار down نکنید: rollback برنامه فقط وقتی مجاز است که نسخه قبلی با schema فعلی سازگار باشد. در غیر این صورت انتشار را متوقف و یک اصلاح forward-only تهیه کنید. اگر بازیابی DB لازم شد، پس از مجوز مالک از backup provider-native به **یک DB مقصد جدید و جداگانه** در Liara Console restore کنید، صحت داده/ledger را بسنجید و فقط بعد از تأیید مقصد، اتصال staging را تغییر دهید؛ هرگز Production را مقصد restore یا آزمایش rollback نکنید.

**پاک‌سازی staging:** پس از ثبت نتیجه QA و نگهداری evidence موردنیاز، مالک باید پایان آزمون و حذف را تأیید کند. ابتدا دسترسی عمومی staging را ببندید و synthetic account/deviceها و هر bucket آزمایشی را طبق سیاست نگهداری حذف کنید؛ سپس App و DB staging را جداگانه از Console حذف کنید تا هزینه ادامه پیدا نکند. پیش از حذف، نام/شناسه منابع را دوباره با placeholderهای staging تطبیق دهید و مطمئن شوید هیچ اتصال یا داده Production در آن‌ها نیست. هیچ worktree، patch، APK، screenshot یا log توسعه را به‌عنوان بخشی از پاک‌سازی Liara حذف نکنید.

**وضعیت فعلی:** این runbook فقط برنامه اجرایی است. در این مأموریت App/DB/bucket ایجاد نشده، deploy/migration انجام نشده، secret/env/DNS تغییر نکرده و backup/restore اجرا نشده است. نام منابع، region دقیق، بودجه نهایی، disclosure معتبر و مجوز مالک همچنان گیت انسانی هستند.

پس از اتصال App به source حاوی همین workspace و تعیین Dockerfile زیر، از ریشه پروژه deploy کنید:

```powershell
liara deploy --path . --platform docker --app mobile-tracker --port 3000 --dockerfile server/Dockerfile
```

Supervisor متغیرهای محرمانه ورود مالک و JWT را فقط به پردازش API و متغیرهای Object Storage را فقط به پردازش Worker می‌دهد. Worker به نام‌کاربری/هش رمز مالک، `AUTH_JWT_*`، `WEB_ORIGIN` یا کلیدهای Firebase نیاز ندارد؛ اما نسخه‌های غیرمحرمانه `OWNER_GRANT_VERSION`، `DEVICE_CONSENT_VERSION` و `DEVICE_PRIVACY_NOTICE_VERSION` را برای فیلتر صحیح export دریافت می‌کند. هر دو پردازش از `DATABASE_URL` و `DATABASE_SSL` مشترک استفاده می‌کنند. `WORKER_POLL_INTERVAL_MS` اختیاری است و پیش‌فرض آن 1500 میلی‌ثانیه است. Worker پورت عمومی جداگانه ندارد و readiness را پیش از پردازش job به‌صورت داخلی بررسی می‌کند. Docker healthcheck از `/healthz` برای liveness استفاده می‌کند تا اولین استقرار پیش از migration هم قابل انجام باشد؛ پس از migration و bootstrap مالک باید API `/readyz` را جداگانه با پاسخ 200 تأیید کند و logهای Worker را از نظر `schema_migrations_pending` بررسی کند.

**این فرمان عملیاتی است و در وضعیت فعلی مجاز به اجرا نیست.** فقط پس از درخواست صریح انتشار و تأیید backup رسمی قابل بازیابی، migrationها را در کانتینر متصل به شبکه خصوصی اجرا کنید:

```powershell
liara app shell --app mobile-tracker --command 'node db/migrate.mjs'
```

سورس فعلی ۱۸ migration تا `0018_notification_metadata_approval_policy.sql` دارد و `/readyz` علاوه بر schema/ledger، disclosure کامل و تنظیمات هویت/JWT را نیز لازم می‌داند. هیچ‌یک از این migrationها در این مأموریت روی production اجرا نمی‌شوند. فهرست backup خالی یا نامشخص به معنی بسته بودن gate است. در Liara فقط App ترکیبی `mobile-tracker` فعال گزارش شده است؛ `liara.worker.json` و `server/Dockerfile.worker` تنظیمات قدیمی split-worker هستند و نباید به‌عنوان برنامه دوم deploy شوند.

## اتصال به سایت فعلی

صفحه معرفی عمومی در `/` و پنل خصوصی در `/dashboard` ارائه می‌شوند؛ API نیز از همان مبدأ و زیر `/v1` در دسترس است. اگر این برنامه باید زیر دامنه‌ای مانند `tracker.<your-domain>` منتشر شود، دامنه واقعی و تنظیمات سایت اصلی باید جداگانه بررسی شوند. این نام فقط مثال است و هنوز هیچ DNS/Cloudflare یا Liara custom domain پیکربندی نشده است؛ مقصد CNAME/A را فقط از پنل Liara دریافت و پس از تأیید دامنه واقعی ثبت کنید. اتصال زیرمسیر فقط پس از بررسی reverse proxy انجام شود؛ proxy باید صفحه و `/v1` را به برنامه هدایت کند و cookie path و origin را حفظ کند. هیچ تغییری در DNS یا سایت اصلی در این workspace انجام نشده است.

## بررسی بعد از استقرار

- `GET /healthz` باید پاسخ 200 بدهد و فقط liveness پردازش HTTP را نشان می‌دهد.
- `GET /readyz` فقط پس از آماده بودن دیتابیس/schema، تنظیمات کامل ورود خصوصی/JWT، مبدأ HTTPS production و عضویت فعال مالک پاسخ 200 می‌دهد؛ خطای آماده‌نبودن جزئیات secret را افشا نمی‌کند.
- ورود وب را با نام کاربری و رمز عبور آزمایش کنید.
- اپ اندروید باید با همان حساب وارد شود و یک device مستقل بسازد.
- بعد از فعال‌سازی رضایت سلامت دستگاه، اولین heartbeat باید در پنل دیده شود.
- برای مشاهده وضعیت آنلاین، آخرین heartbeat باید تازه باشد؛ زمان اجرای JobScheduler در Android ممکن است به‌دلیل Doze و سیاست سازنده گوشی عقب بیفتد.

Object Storage، ClamAV و قابلیت‌های فایل برای نسخه Mobile Tracker لازم نیستند و تا زمان پیکربندی کامل آن‌ها غیرفعال می‌مانند.

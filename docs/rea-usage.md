# راهنمای استفاده از REA در DeviceControl

این سند اتصال توسعه‌ای و اختیاری REA به فرایند تحلیل DeviceControl را توضیح می‌دهد. REA ابزار تحلیل زمان توسعه است؛ جزء runtime محصول، کتابخانه Android، سرویس backend یا وابستگی تولیدی نیست.

## نسخه و سازگاری محیط

- مخزن رسمی: <https://github.com/morluto/rea>
- بسته npm رسمی: `rea-agents`
- نسخه‌ای که تحلیل مرجع DeviceControl با آن انجام شد: `6.7.0`
- نسخه ثبت‌شده در `main` هنگام نگارش این سند: `6.10.1`
- Node محلی مشاهده‌شده در این workspace: `24.21.0`

Node `24.21.0` با `rea-agents@6.7.0` سازگار است (`^24.11.0`) اما شرط نسخه `6.10.1` را برآورده نمی‌کند (`^24.22.1`). برای استفاده در همین محیط، نسخه `6.7.0` را صریح pin کنید؛ برای نسخه جدیدتر ابتدا Node را طبق نیازمندی همان release ارتقا دهید. از `@latest` بدون بررسی `engines` استفاده نکنید.

## نصب و اجرای CLI در PowerShell

برای اجرای یک‌باره، نیازی به نصب سراسری یا افزودن dependency به DeviceControl نیست:

```powershell
Set-Location 'D:\hirmand\DeviceControl'
node --version
npm.cmd --version
npx.cmd --yes rea-agents@6.7.0 --version
```

فرمان آخر در این workspace با خروجی `6.7.0` آزموده شد. `npx` بسته را در cache کاربر نگه می‌دارد؛ آن را به `package.json` پروژه اضافه نمی‌کند.

## بررسی آمادگی و ابزارها

```powershell
npx.cmd --yes rea-agents@6.7.0 doctor --json
npx.cmd --yes rea-agents@6.7.0 doctor --provider jadx --json
npx.cmd --yes rea-agents@6.7.0 inspect-apktool-client --format json
```

این فرمان‌ها تشخیصی‌اند و APK را نصب یا اجرا نمی‌کنند. در بررسی انجام‌شده:

- Node `24.21.0` و Windows x64 برای نسخه `6.7.0` پذیرفته شدند.
- provider مربوط به JADX آماده نبود؛ نسخه `6.7.0` به JAR ارائه‌شده توسط کاربر از خانواده `jadx-headless-mcp 0.7.1` نیاز دارد.
- Ghidra، IDA، Hopper و Kuna آماده/پیکربندی نبودند؛ Hopper روی Windows پشتیبانی نمی‌شود.
- launcher مربوط به Apktool در PATH پیدا نشد.
- ثبت‌های MCP موجود برای Claude Code، Claude Desktop، Codex، Copilot CLI و Cursor با `6.7.0` هم‌نسخه بودند و skill نسخه 42 هم‌تراز بود. ثبت VS Code موجود نبود و doctor آن را `config_drift` گزارش کرد.

به‌دلیل وجود ثبت‌های سالم، برای استفاده از CLI نیازی به `rea setup` نیست. اجرای setup ممکن است فایل‌های تنظیمات agent را تغییر دهد؛ برای رفع وضعیت VS Code فقط پس از بررسی یک `--dry-run` و تأیید صریح انجام شود.

## مثال تحلیل APK مرجع DeviceControl

ابتدا hash را بررسی کنید:

```powershell
$apk = 'D:\hirmand\DeviceControl\reference\app.apk'
$expected = 'd56fdb9f42beb123595f809d4c206efbfdd58f9436064f9bff4f5673195c8f77'
$actual = (Get-FileHash -LiteralPath $apk -Algorithm SHA256).Hash.ToLowerInvariant()
if ($actual -ne $expected) { throw 'APK hash mismatch; analysis stopped.' }
```

سپس inventory ایستای artifact را اجرا کنید:

```powershell
npx.cmd --yes rea-agents@6.7.0 inspect-artifact $apk --format json
```

برای فایل‌های native استخراج‌شده و مورد تأیید، هر فایل را جداگانه بررسی کنید:

```powershell
npx.cmd --yes rea-agents@6.7.0 inspect-artifact 'D:\path\to\selected-native.so' --format json
```

### محدودیت‌های همین APK

این APK فاقد DEX/JAR است؛ بنابراین `inspect-android-package`، جست‌وجوی کلاس و decompile متدها نمی‌توانند کد Java/Kotlin را از آن بازیابی کنند. در زمان تحلیل ثبت‌شده، JADX و Apktool نیز آماده نبودند. decode منابع/manifest با Android SDK `aapt` انجام شد. استخراج کامل ZIP نیز به‌دلیل برخورد نام مسیرها در فایل‌سیستم case-insensitive ویندوز رد شد؛ فقط ELFهای منتخب با نام یکتا استخراج شدند.

امضای APK نیز در بررسی قبلی با `v2 CHUNKED_SHA256 digest mismatch` شکست خورد. این فایل را نصب، launch، sideload یا به دستگاه متصل نکنید. تحلیل ایستای انجام‌شده را از `docs/reference-analysis.md` و `docs/reference-analysis-runbook.md` ادامه دهید؛ لازم نیست برای تکرار کار، APK را دوباره تحلیل کنید مگر آنکه پرسش تازه‌ای با شواهد موردنیاز مشخص شده باشد.

## پیش‌نیازهای Android در REA

برای APK دیگری که واقعاً DEX دارد و مجاز به تحلیل آن هستید:

- خانواده JADX در REA `6.7.0` به JDK کامل (شامل compiler module) نسخه 17 یا بالاتر و JAR سازگار `jadx-headless-mcp 0.7.1` نیاز دارد.
- JAR و JDK را جداگانه و از منبع رسمی تهیه کنید؛ hash را با metadata همان release از REA تطبیق دهید. `REA_JADX_MCP_JAR` و در صورت نیاز `JAVA_HOME` باید در همان محیطی باشند که CLI یا MCP server اجرا می‌شود.
- Android SDK یا emulator برای تحلیل ایستای APK لازم نیست. ADB و دستگاه/emulator فقط برای workflowهای device/runtime جداگانه لازم‌اند؛ آن workflowها را برای APK مرجع DeviceControl اجرا نکنید.
- resource decoding به Apktool جداگانه (حداقل نسخه اعلام‌شده در مستندات release انتخابی) نیاز دارد و با `REA_APKTOOL_COMMAND` معرفی می‌شود. REA خودش Java، JADX، Apktool یا Android SDK را نصب نمی‌کند.

توجه: مستندات `main` اکنون برای release جدیدتر JADX `0.8.0` را pin می‌کنند؛ آن تنظیم را به نسخه `6.7.0` تعمیم ندهید. نسخه engine باید با نسخه REA مورد استفاده تطبیق داده شود.

## وابستگی‌ها، API Key و حریم خصوصی

- خود REA به Node.js و npm نیاز دارد؛ CLI/MCP محلی از طریق stdio اجرا می‌شود.
- برای اجرای REA کلید API اختصاصی REA لازم نیست. استفاده از agent ممکن است از مدل/ارائه‌دهنده‌ای استفاده کند که حساب، اشتراک یا API key مستقل خودش را دارد؛ این نیاز از REA جداست.
- تحلیل فایل در REA محلی است؛ اما خروجی‌ای که به agent/model ارسال می‌شود تابع سیاست داده‌های همان model provider است. فایل‌ها و خروجی‌های حساس را بدون مجوز به agent ابری ندهید.
- decompilerهای تجاری مثل Hopper، IDA و JEB مجوز مستقل خود را دارند. REA مجوز یا کلید آن‌ها را فراهم نمی‌کند.

## مرز ادغام با DeviceControl

کاربرد مجاز REA در این پروژه: بررسی ایستای APKهای مجاز، inventory منابع و manifest، تحلیل کتابخانه‌های native، مستندسازی شواهد و کمک به طراحی قابلیت‌های شفاف و رضایت‌محور.

REA نباید در APK نهایی Android، backend، پنل وب یا دیتابیس DeviceControl جاسازی شود. هیچ API/runtime dependency یا انتقال داده‌ای میان REA و اجزای محصول لازم نیست. خروجی تحلیل فقط سند توسعه‌ای است و هر نتیجه باید همراه با hash، نسخه ابزار، محدودیت provider و سطح قطعیت ثبت شود.

برای حفظ استقلال محصول:

- `rea-agents` را به dependencyهای `android/`، `server/` یا `web/` اضافه نکنید.
- endpoint، token، database یا storage خارجی برای REA تعریف نکنید.
- از قابلیت‌های runtime نظیر ADB، capture، Frida یا instrumentation روی دستگاه واقعی استفاده نکنید مگر آنکه هدف، مجوز و رضایت جداگانه و دامنه تست صریحاً تعریف شده باشد.
- از تحلیل برای بازسازی stealth، ضبط مخفی، جمع‌آوری محتوای خصوصی، دورزدن مجوزها یا کنترل اجباری دستگاه استفاده نکنید.

## وضعیت اعتبارسنجی این راهنما

- `npx.cmd --yes rea-agents@6.7.0 --version`: موفق، خروجی `6.7.0`.
- `doctor --provider jadx --json`: اجرا شد؛ Node و host سالم، JADX فاقد JAR پیکربندی‌شده.
- `inspect-apktool-client --format json`: اجرا شد؛ launcher Apktool در PATH موجود نیست.
- تحلیل artifact و استخراج منتخب قبلاً در runbook پروژه ثبت شده‌اند؛ این سند آن عملیات را دوباره اجرا نمی‌کند.
- هیچ فایل APK نصب یا اجرا نشده و هیچ تنظیم agent تغییر داده نشده است.

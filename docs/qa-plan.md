# QA and release validation plan

## Android

- Fresh install, enrollment approval, device rename/unlink and re-enrollment.
- Every capability starts disabled; grant/deny/revoke Android permission and verify UI/server state.
- The local per-device pause switch, account-wide owner pause and per-capability revocation stop collection. Verify pause/resume version conflicts, owner-only authorization, recent-auth requirement for resume, server-side rejection of every device ingestion route, and Android fail-closed behavior when `accountPaused` is missing. Verify notification listener/outbox lock behavior, 30-day local expiry, max-20 selected packages, fresh server gate immediately before POST and 403 cleanup. Explicit notification withdrawal must still reach the server while account collection is paused or the disclosure version has rotated.
- Owner capability reads include `accountPaused`; the dashboard must show health and notification collection as ineffective during global pause even when each individual grant and consent receipt remains current.
- JobScheduler retry/stop behavior under airplane mode, captive portal, DNS failure, TLS failure, clock skew and process death.
- Android API-level matrix for notification-listener settings, package visibility and Android background scheduling. Location, installed-app inventory and file transfer are out of scope and their permissions/UI/client helpers must remain absent.
- Verify public privacy-notice version discovery before login: unavailable API or version mismatch must keep sign-in and collection controls disabled; verify an older local receipt triggers the current English notice.
- Explicit API coverage: 26/28 baseline, 29/30 background-location/package-visibility transitions, 33/34 notification/foreground-service changes, and 36/37 job quotas/target behavior.
- Verify notification title/text/extras/attachments never enter persistent storage, local queues, crash reports or server requests.
- Verify no sensitive data in logcat, crash reports, backups, exported components or app-switcher previews.

## Local build and physical-device acceptance runbook

The following commands are preparation only. A successful local Debug build does not prove installation, live API enrollment or Release signing. The reserved `.invalid` host is deliberately non-routable and is only a safe build placeholder; replace it with an owner-provided staging HTTPS `/v1` URL before any network test. Do not install against the live Liara API until a dedicated safe test account and an approved test device are available; do not use a production owner's everyday account for smoke tests.

```powershell
cd 'D:\hirmand\my mobile tracker'
$env:ANDROID_HOME = Join-Path $env:LOCALAPPDATA 'Android\Sdk'
$env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr'
.\gradlew.bat :android:app:testDebugUnitTest :android:app:assembleDebug :android:app:lintDebug `
  -PmobileTrackerApiBaseUrl=https://staging.invalid/v1
Get-FileHash -Algorithm SHA256 '.\android\app\build\outputs\apk\debug\app-debug.apk'
Get-Item '.\android\app\build\outputs\apk\debug\app-debug.apk' | Select-Object Length,LastWriteTime
```

When a dedicated test device/emulator and safe test account are explicitly available, first verify its identity with `adb devices -l`, then capture the approved serial and install only the project Debug APK:

```powershell
$deviceSerial = Read-Host 'Serial of the approved test device'
if ([string]::IsNullOrWhiteSpace($deviceSerial)) { throw 'An approved device serial is required.' }
adb -s $deviceSerial install -r '.\android\app\build\outputs\apk\debug\app-debug.apk'
```

Run the Android checks above, verify server-side state and revocation, then remove the test device/account through the supported owner workflow. Never install or execute the reference APK. The current environment has the Android SDK/ADB and `adb devices -l` detects one attached device, but no dedicated safe test account has been provided; therefore no APK installation or physical-device E2E result is claimed. Do not install until both the device and safe account are explicitly approved.

Release signing is a separate gated step. It requires the user's original signing keystore and all four existing process environment variables: `MOBILETRACKER_RELEASE_STORE_FILE`, `MOBILETRACKER_RELEASE_STORE_PASSWORD`, `MOBILETRACKER_RELEASE_KEY_ALIAS`, and `MOBILETRACKER_RELEASE_KEY_PASSWORD`. Supply them through a secure local environment; never put them in source, command-line literals, logs, `.env` committed to a repository, or this chat. Only after the original key is available, run:

```powershell
cd 'D:\hirmand\my mobile tracker'
$env:ANDROID_HOME = Join-Path $env:LOCALAPPDATA 'Android\Sdk'
$env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr'
.\gradlew.bat :android:app:validateMobileTrackerReleaseConfiguration :android:app:assembleRelease `
  -PmobileTrackerApiBaseUrl=https://staging.invalid/v1
```

Do not generate a replacement key. Without the original keystore, no Release artifact or signing-continuity claim is valid.

## API and persistence

- Enrollment challenge expiry, one-time use, brute-force limits and account binding.
- Access/refresh expiry, atomic rotation, replay of old refresh token, concurrent refresh race and immediate device-generation revocation.
- Capability ingestion rejected unless owner grant and device consent are both active; reported OS permission remains advisory and the app must independently check Android permission.
- Installed-app inventory/usage ingestion is outside product scope and its product HTTP routes must remain unregistered/404; no inventory snapshot is collected or shown. The 25-relation worker readiness inventory includes the legacy child table only because retention/deletion cleanup safely removes pre-existing rows.
- Notification metadata requires the owner package allowlist, current owner-grant disclosure version, current device-consent version and OS notification access; the transaction rechecks those versions. Stale versions must return 403 without inserting events. Title/body/sender/attachments/raw extras are rejected, and clearing the allowlist stops ingestion immediately.
- Cross-account and cross-device IDOR tests for every read/write route.
- Duplicate event IDs under concurrent submission, out-of-order sequence, oversized payload, unknown schema fields and malformed timestamps; verify sequence advancement and insert share one database transaction.
- Rate limits per account/device/IP under concurrent load and bounded pagination; verify shared-store behavior across API instances.
- Database transaction failure, migration rollback/forward, backup restore and deletion retry.
- Retention windows are based on server receive time; verify API/export filtering and bounded physical cleanup while retaining the latest permitted device-health snapshot per device. Notification metadata remains bounded to its 30-day retention window.
- Terminal export/deletion failure remains visible; verify explicit audited operator requeue after the dependency is restored and confirm enqueue/requeue is never reported as completion.
- Legacy file/upload HTTP routes remain disabled; internal deletion cleanup must safely remove pre-existing object versions and expired intents without exposing file browsing or upload capability. Expired-intent cleanup must lock/recheck `consumed_at` before deleting storage; upload completion must recheck expiry after object inspection.
- Worker SIGTERM during schema-pending or database-unavailable backoff must interrupt the long sleep and close resources before the combined supervisor's 20-second kill timeout.
- Notification allowlist cross-account/role checks, stale version handling, duplicate event replay and concurrent sequence advancement.
- Synthetic ten-device fleet acceptance: one test account, ten active device rows, ten distinct asset codes, complete cursor pagination and cross-account isolation; no employee names or production data.

## Web dashboard

- Role matrix (owner/admin/reader), CSRF/XSS, session expiry and re-authentication for destructive actions.
- Capability toggle reflects server state and does not imply Android permission is granted.
- Device revoke is immediate and cannot be undone with an old token.
- Data-request/delete workflow status and failure recovery are visible; export download remains disabled in the product API.
- Data-request history uses stable cursor pagination; loading, empty, 401, 403, 409, 410 and 503 states remain distinguishable.

## Release criteria

- All critical and high security tests pass.
- No unresolved privacy blocker or undocumented collection.
- API contract validation and migration tests pass.
- Supported Android versions and OEM background limitations are documented.
- QA evidence includes build SHA, test command, result, environment and known limitations.

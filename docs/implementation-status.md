# Mobile Tracker implementation and validation status

Last reviewed: 2026-11-29. Application-code `main` base for the current Android follow-up: `0515829931b8532e37ff8ce2946d50a8ca4baf9d` (PR #13 documentation-only merge). PR #10 merged at `2bad37cbbad281fabbf490231b2709b72745a3cc`; PR #11 merged at `dea1bbac13883d0d7fc92b424be8138a3a62bf5e`; PR #12 merged at `fec8b13c976c0096b5622f2a6d0308dad6629be0`; PR #13 merged at `0515829931b8532e37ff8ce2946d50a8ca4baf9d`. Current Android follow-up branch `fix/android-async-session-credentials-20261129` is not yet merged; its local validation is 71/71 with lint and assemble passing. Final GitHub Backend, Web and Android checks passed on PR #13 head `e9efa858962dd2a6888302a9693508ec62d94086`. Hosted SDK repository does not publish API 37, so Android CI uses API 36 as a compatibility target while local validation uses the configured API 37 target. The original `D:\hirmand\my mobile tracker` checkout and patch backup remain preserved.

## Approved product boundary

Only two capabilities are in scope: `device_health` and optional `selected_notification_metadata`. Health data is bounded to random installation identity, manufacturer/model/Android version/app version, heartbeat timestamp/sequence, battery percentage and charging state. Network transport and application-health telemetry are not collected, rejected by the HTTP contract, and stored as NULL in new snapshots. Notification capture is off by default and requires a current privacy notice, separate device consent, local user-selected packages, Android Notification Access and the owner's independent allowlist. Stored metadata is limited to package/app identity, category, posted/received timestamps, opaque-key hash and posted/removed state. Title, body, sender and message content are never read or stored.

Location, installed-app inventory/usage, file upload/browsing, contacts, SMS, calls, calendar, microphone/camera, clipboard, audio/video/screen capture, Accessibility monitoring, stealth, remote lock/wipe/control and surveillance are explicitly excluded. Installed-app ingestion and read routes are filtered out of the active HTTP route table and return 404. Legacy modules, schema and a retention path that preserves the latest old snapshot still exist; no new API collection is exposed, but pre-existing inventory rows may remain until a separately approved, backed-up cleanup. Do not treat legacy table existence as product authorization.

## Architecture and verified behavior

| Layer | Implementation |
|---|---|
| Android | Native Kotlin app; password enrollment; per-install device credentials encrypted by Android Keystore; versioned privacy notice; independent health and notification consent; JobScheduler; optional FCM data-only `sync_now`. Consent version and current notice are checked before health reads and notification outbox transmission. |
| Backend | Node.js 24 ESM API; same-origin RTL dashboard; owner/admin/reader authentication; account/device authorization; transactional capability and privacy gates; rate limiting; audit events. |
| Membership | Existing `account_members` roles; migration 0016 adds scrypt-hashed admin/reader credentials linked to those rows; no parallel account system or plaintext password storage. |
| PostgreSQL | `devicecontrol` schema; additive migrations 0001–0018; SHA-256 migration ledger; lexical runner with PostgreSQL advisory lock, checksum drift rejection and transactional DDL. |
| Worker | Durable data-request queue under the combined-host supervisor; `FOR UPDATE SKIP LOCKED`; lease renewal and expiry enforcement; bounded retry/recovery; retention and safe legacy cleanup. Stale workers cannot renew/defer/fail/complete after lease expiry or reclaim. |
| Firebase | Encrypted FCM registration tokens; data-only sync request; no notification content sent to Firebase. |
| Deployment | One Liara Docker App `mobile-tracker`, `server/Dockerfile`, combined API/worker supervisor, private PostgreSQL `theglobalinformationnetwork`. |

`liara.worker.json` and `server/Dockerfile.worker` are retained legacy split-worker artifacts; no separate worker app is active.

## Current local validation

| Area | Exact result | Qualification |
|---|---|---|
| Backend | Fresh `npm.cmd test`: **236 tests, 234 passed, 0 failed, 2 intentionally skipped** | Includes all 18 migrations in PGlite, readiness, route filtering, owner/admin/reader sessions, account/device authorization, strict consent payload validation, malformed/oversized JSON contracts, static dashboard module serving, worker leases, privacy retention, a synthetic ten-device fleet/account-isolation regression and deployment-documentation consistency. The two skips are intentionally disabled legacy file-delete and upload-intent HTTP routes. |
| Migration runner | Five dedicated runtime tests **5/5**; migration policy tests **20/20**; PostgreSQL/PGlite integration **41/41** | All 18 checked-in migrations apply repeatably in PGlite; checksum drift, rollback, ledger insertion recovery and partial DDL recovery pass. The operational `db:migrate` CLI was not run against a database: `npm.cmd run db:migrate` stops because `.env` is absent; `db:migrate:env` stops because `DATABASE_URL` is unset. No DB connection or migration was attempted. |
| Readiness | Worker: **25 relations**; API: **26 relations**; both require all 18 migration markers | `/healthz` is liveness; `/readyz` is DB/schema/ledger/config readiness. Production currently fails `/readyz` with `schema_migrations_pending`. |
| Web | Fresh `npm.cmd test`: **70/70 passed**; `npm.cmd run build`: success, **14 checked assets** | Includes owner/admin/reader views, asset-code flows and audit labels, consent-version parsing, notification history privacy states, RTL and pagination. Production static serving now exposes every relative module imported by `web/app.js`. No standalone Web lint/typecheck script is defined in `web/package.json`. |
| Android | PR14 plus local ANR/consent-race follow-up `:android:app:testDebugUnitTest`: **77/77 passed**; `:android:app:lintDebug`: success (0 errors, 0 warnings); `:android:app:assembleDebug`: success | Forced local rerun (`--rerun-tasks`) compiled Kotlin, ran tests, lint and assembled with API 37 and without ignored local `google-services.json`. Kotlin compilation still emits 2 pre-existing Firebase deprecation warnings. PR14 CI passed on its then-final head; the additional lock-free revocation latch, off-main-thread outbox/credential work and stale health-enable response fencing are a new unpushed follow-up and must pass CI on the exact final PR head before merge. Regression coverage proves revocation latches do not wait on credential refresh, async outbox cleanup remains ordered after an in-flight send, stale enable responses cannot override a newer health-consent revoke or survive credential clear/new enrollment, and invalidated requests release only their own in-flight UI state. All MainActivity credential snapshots and outbox-lock waits are moved to IO. Android runtime behavior and OEM scheduling remain unverified. |
| Debug APK | Current local follow-up artifact `android/app/build/outputs/apk/debug/app-debug.apk`; **3,801,598 bytes**; SHA-256 `51E2569895B0D94D6E21EBE23EAA340D2375CA1F6D8017583F23506189B0A3E5` | v2 APK signature verified, one signer; `zipalign -c 4` passed. `BuildConfig.API_BASE_URL` is the reserved non-routable `https://staging.invalid/v1`; build has no project Firebase config, so FCM is not active. This is a debug artifact, not a connected staging client or Production-compatible release. No APK was installed. Debug signing is not Release signing. |
| Node syntax/typecheck | `node --check` passed for all **142** server `.mjs` files in the integration worktree; full backend suite passed. | No separate TypeScript typecheck or server lint script is defined in `server/package.json`; Web is plain JS and Android Kotlin compilation occurs in Gradle tests/build. |
| Docker | `server/test/docker-context.test.mjs`, combined-host, PID 1 and healthcheck tests pass as part of backend suite | Dockerfile/context/config statically reviewed. Docker CLI/Engine is unavailable, so no local image build or runtime container test is claimed. No remote Liara build was run. |

## Consent, privacy and recovery guarantees

- Device API returns per-capability `acceptedConsentVersion`; a stale or missing consent version, stale privacy notice, revoked owner grant, missing device consent or paused account makes the capability ineffective.
- `POST /devices/me/heartbeat` independently checks the current device-consent version, owner grant and current privacy notice; stale consent/notice returns 403 and writes no snapshot. Notification ingestion now checks the current owner-grant disclosure version and notification-consent version both before normalization and again inside the final PostgreSQL transaction, in addition to allowlist, OS-permission and account-state checks.
- Android checks exact `consentVersion == acceptedConsentVersion` before health read/send and before notification outbox read/send. Version expiry clears local notification consent/activation/gate/outbox and requires fresh user action. OS permission revocation clears local outbox and reports consent false.
- Owner history and summary reads serialize with grant/consent/notice/OS-permission revocation using shared locks. `eventCount` and `lastNotificationAt` are omitted when not currently authorized. History remains bounded/paginated and retained rows follow the existing 30-day policy; revocation does not silently delete retained rows.
- New and previously generated exports are filtered at snapshot and artifact-read time. Only currently authorized `device_health` and `selected_notification_metadata` are included; legacy location, app-inventory, files and broad permission-state fields are excluded.
- Notification allowlist is capped and validated; Android package grammar matches backend `PACKAGE_RE`; no notification title/body/sender fields exist in the product schema or Android mapping.
- Worker lease duration is propagated from claim; renewal interval is clamped below lease duration; renew/defer/fail/complete require an unexpired lease. PGlite regression proves exact expiry, stale-worker rejection, reclaim and successful replacement-worker completion.
- Admin/reader JWTs carry the exact credential `updated_at` version. Authentication compares it with the current credential row, and credential updates advance that timestamp monotonically; a password reset, username change or role change invalidates existing member sessions. Owner JWTs remain independent of member credentials.
- A pending account-deletion request invalidates existing admin/reader sessions as well as blocking new member login; the owner session remains available to inspect deletion progress.
- Owner capability reads include the account-wide `accountPaused` gate; Web uses it for health and notification effective-state summaries and fails closed if the field is missing.
- Expired upload cleanup locks and rechecks the intent before external object deletion; completion rechecks expiry after storage inspection. This prevents a consumed file from being registered after a stale expiry check or its object being removed by a racing sweeper.
- Worker receives the non-secret consent/grant/privacy version configuration used by export filtering, while owner/JWT and Firebase server credentials remain excluded. Long schema/database retry sleeps are abortable on SIGTERM so the worker can reach resource cleanup within the supervisor shutdown window.

## APK reference parity

The operational matrix is in [`apk-reference-parity.md`](./apk-reference-parity.md); the static evidence summary is in [`reference-analysis.md`](./reference-analysis.md). The reference APK has no standard `classes*.dex`, JAR or nested APK, six ARMv7 shared libraries and a separate ELF32 ARM SQLite executable asset. ZIP CRCs pass, v1 manifest verification reports no DEX section, and v2 signature verification fails with a chunked SHA-256 digest mismatch. The APK was not installed or executed; runtime navigation, network endpoints and button behavior remain unknown. Manifest permissions/components/strings are evidence of declarations only, never proof of runtime behavior or permission to implement excluded surveillance capabilities.

The raw REA run is preserved read-only in the separate `D:\hirmand\DeviceControl\analysis-output\rea-6.7.0-20261127-165250` workspace. No changes were made to that separate repository/workspace. That run does not include full AAPT/apksigner/jarsigner console transcripts; those outputs are not claimed as raw reference evidence.

## Docker and Liara

`docs/docker-deployment.md` records the actual Node 24 build/runtime stages, root `.dockerignore`, combined supervisor, credential separation, `/healthz` versus `/readyz`, and manual migration orchestration. `docs/liara-deployment.md` records the current app/DB state and the backup gate. `docs/qa-plan.md` contains the device and original-key Release runbook. No migration runs automatically at container startup.

## Live production state — unchanged

| Item | Last confirmed observation |
|---|---|
| Liara app | `mobile-tracker`, ACTIVE; no separate worker app |
| PostgreSQL | `theglobalinformationnetwork`, private network, status OK |
| Production ledger | Not directly queried; live `/readyz` reports `schema_migrations_pending`. Source now has 18 migrations through 0018. Exact production ledger remains unverified. |
| Live `/healthz` | HTTP 200 |
| Live `/readyz` | Fresh read-only probe: HTTP 503 `{"status":"not_ready","error":"schema_migrations_pending"}` |
| Live `/v1/privacy-notice` | Fresh read-only probe: HTTP 200, `requiredVersion=privacy-notice-v2`; source requires v3 |
| Worker logs | Release v16 recorded `Worker paused (schema_migrations_pending)`; older v7 had `42P01` before readiness hardening |
| Backup | Fresh read-only `liara db backup list` reported `[]`; no provider-native PostgreSQL backup has been confirmed in Liara Console |

**Production was not changed:** no backup, migration, deploy, environment mutation, DNS change, public DB access or production data write. Do not deploy or run migrations 0014–0018 until a valid provider-native backup is explicitly verified in Liara Console and the owner explicitly requests release. Keep PostgreSQL private-only.

## Git and file preservation

The current Android follow-up branch is based on application-code `main` SHA `0515829931b8532e37ff8ce2946d50a8ca4baf9d`. PR #10, #11, #12 and #13 are merged with all three CI checks green on their final heads. The original checkout, all 27 original untracked items and `D:\hirmand\mobile-tracker-local-changes-20261129.patch` remain preserved. No reset, clean, force-push or file cleanup was performed.

## Remaining external blockers

1. **Liara backup/deploy:** provider backup list is empty; owner/operator must create and verify a recoverable provider-native backup in Liara Console. Until then, production migration and deploy remain blocked. Real production ledger and disclosure configuration remain unverified.
2. **Docker image:** install/start Docker Engine locally to run the documented `docker build`; static context and Docker tests already pass. Remote build is not a workaround for the production backup gate.
3. **Physical-device E2E:** ADB detects Samsung SM-J730F (Android 9/API 28). No installation, replacement or app execution was performed. Owner must explicitly confirm company test ownership and authorize installation; a dedicated safe test account is also missing.
4. **Release signing:** provide the original signing keystore securely through the four documented process environment variables. No replacement key was created; no Release APK was built.
5. **Organization disclosure/allowlist:** controller, contact, processor, region, backup/audit retention and approved package IDs require verified values from the organization owner. Notification metadata remains disabled until exact package IDs are approved.
6. **Legacy inventory retention:** installed-app collection/read routes are unregistered and return 404, but legacy tables and the worker rule preserving the latest historical inventory snapshot remain. A purge requires an owner-approved plan and verified backup; no purge or migration was performed.
7. **Reporting scope:** current dashboard provides live fleet summaries, per-device 30-day battery history and bounded security-event/audit views. A scheduled/exportable management-report workflow is not implemented or claimed complete.

## Safety status

No secret values, passwords, database URL or signing material were read or printed. PR #10, #11 and #12 were merged after final CI success. No reference APK execution, device installation, production mutation, migration, deploy, public DB exposure or user-file cleanup occurred. The original checkout and patch backup remain preserved. Production deployment, physical-device E2E, Docker image build, legacy inventory purge and Release signing remain externally blocked rather than claimed complete.

# Mobile Tracker implementation and validation status

Last reviewed: 2026-11-28. Workspace: `D:\hirmand\my mobile tracker`.

## Product boundary

Transparent management of organization-owned/enrolled Android devices. The active capabilities are `device_health` and optional `selected_notification_metadata`. Health reports bounded device model/version metadata and battery percentage/charging state; `networkTransport` and `appHealth` remain `unknown`. Notification capture is off by default and requires the current privacy notice, separate device consent, local app selection, Android Notification Access and the owner's separate allowlist. Only package/app identity, category, posted time, opaque-key hash and posted/removed state are stored; title, body, sender and notification content are never collected.

Location, installed-app inventory, files, SMS/calls, personal content, app-usage history, microphone/camera and clipboard are outside the product scope. Legacy backend modules/tables may remain for compatibility, but those collection routes are not registered by the product API and unsupported capabilities fail closed.

## Architecture

| Layer | Current implementation |
|---|---|
| Android | Native Kotlin app, owner-password enrollment, independent per-install device credentials encrypted with Android Keystore, mandatory versioned privacy notice, separate health/notification consent, JobScheduler heartbeat and optional FCM data-only sync command |
| Backend | Node.js 24 ESM API, same-origin RTL dashboard hosting, private owner/member authentication, account/device authorization, transactional capability gates, rate limiting and security audit |
| Membership | Existing `account_members` roles `owner/admin/reader`; migration 0016 adds scrypt credentials for admin/reader linked by FK to existing membership rows; no parallel account system |
| Database | PostgreSQL, schema `devicecontrol`, additive migrations 0001–0016, SHA-256 migration checksums and advisory-lock migration runner |
| Worker | Independent child process under the same Docker App supervisor; durable data-request queue, lease renewal, retries, retention and fail-closed legacy cleanup |
| Firebase | Firebase Admin FCM sender, encrypted registration tokens (AES-256-GCM), data-only `sync_now` payload; no notification content is sent to Firebase |
| Deployment | One Liara Docker App `mobile-tracker`, `server/Dockerfile`, combined API/Worker supervisor, private PostgreSQL service `theglobalinformationnetwork` |

The active Liara app list contains only `mobile-tracker`; no separate worker app is active. `liara.worker.json` and `server/Dockerfile.worker` are retained legacy split-worker artifacts and are not part of the current deployment path.

## Local validation evidence

| Check | Result | Qualification |
|---|---|---|
| Backend tests | Last full-suite run before the latest worker inventory test: 201 tests, 199 passed, 0 failed, 2 intentionally skipped. Latest worker/readiness/migration focused run: 30/30 passed; PostgreSQL PGlite integration: 36/36 passed | The latest readiness tests independently remove each of 25 required relations at both function and HTTP `/readyz` level. The PGlite run covers partial/repeated 0014–0016 DDL. Migration-runner checksum/order behavior has source-level regression coverage, not an end-to-end runner harness. Full `npm.cmd test` should be rerun after the current integration batch. Earlier `npm.cmd audit --omit=dev`: 0 vulnerabilities |
| Backend dependencies | `firebase-admin` upgraded to 14.5.1; ESM app/messaging imports pass; `npm.cmd audit --omit=dev`: 0 vulnerabilities | Source uses ESM entry points and Node 24; no legacy namespace API is used |
| Web | `npm.cmd ci`, latest full suite 53/53 tests, `npm.cmd run build`: success | Includes fail-closed owner grant version handling for configurable `OWNER_GRANT_VERSION`; built `dist/app.js` and grant helper match source. Static RTL dashboard output contains 10 checked assets; no database URL or browser bearer-token storage. Earlier `npm.cmd audit --omit=dev`: 0 vulnerabilities |
| Android | Gradle 9.9.3; latest unit suite 53/53; `assembleDebug` success; `lintDebug` success | Includes explicit notification-withdrawal clearing local consent/outbox and package-name validation matching backend grammar. Debug APK rebuilt after these fixes with `-PmobileTrackerApiBaseUrl=https://mobile-tracker.liara.run/v1`; generated `BuildConfig.API_BASE_URL` verified. Current APK: `android/app/build/outputs/apk/debug/app-debug.apk` (3,937,824 bytes; SHA-256 `2F74AE3659C4CE6D1BD6ECBA85CD18297F56EDA20663FA76F80CF6F6B88ED546`). Privacy notice and notification/permission dialogs have Persian/English resources; policy remains `privacy-notice-v2` because only localization changed. No emulator or physical device was available for end-to-end testing |
| Android release | `validateMobileTrackerReleaseConfiguration` intentionally fails without the existing private signing keystore and its four environment variables | The supplied HTTPS `/v1` API URL passed validation; no signing key/password was read or generated |
| Debug API target | The default build still has an empty API URL; the current debug artifact embeds `https://mobile-tracker.liara.run/v1` | The URL is a public endpoint, not a credential. Debug signing is not a production release |
| Docker context | Regression test confirms Android source, local properties, Firebase client config, signing material and service-account JSON are excluded | Docker CLI/Engine is unavailable locally; remote Liara build has not been run |
| Git | This workspace is not a Git worktree. GitHub `mohammad37496/Mobile-tracker` has only `main` (SHA `123af9ab98405017444ad1e98c9165e0ed9d4659`) and its tree contains only `README.md` | A nearby `D:\hirmand\DeviceControl` repository is only a possible predecessor: it has no configured remote, HEAD `d5aa9a3`, ten migrations, and extensive user modifications/untracked files; common source files differ. It is not safe to treat it as the target repository or copy its `.git` metadata. No commit, push or PR was made |

## Live Liara and PostgreSQL evidence

| Item | Observed state |
|---|---|
| Liara app | `mobile-tracker`, `ACTIVE`; only active app returned by app listing |
| PostgreSQL service | `theglobalinformationnetwork`, `OK`; app can connect over its private network |
| App environment | 13 variable names are configured, including database, JWT, owner, web origin and Firebase/FCM settings; values were not read or printed |
| Container runtime | Node.js 24.22.3 |
| `/healthz` | HTTP 200 |
| `/readyz` | HTTP 200 with `{"status":"ready"}` from the live API, despite the database ledger being at 0013; this is a confirmed false-positive from stale deployed readiness code |
| Dashboard static modules | `/src/dashboard-ui.mjs` and `/src/dashboard-members.mjs` both return HTTP 404. Current source allowlist, local `web/dist` hashes and focused HTTP regression test are correct; live HTML/JS bundle is materially older |
| Production migration ledger | Read-only query confirms 13 migrations recorded; latest `0013_fcm_device_tokens.sql`; 0014, 0015 and 0016 are pending; `account_member_credentials` is absent |
| Deployed source | Live dashboard bundle is older than local built assets; deployed API readiness is older than current source's 0016/schema checks |
| Worker log | Release v16 recorded `Worker paused (schema_migrations_pending)` at startup. Older v7 logs showed `42P01` before the worker readiness gate was corrected |
| Backup | `liara db backup list --name theglobalinformationnetwork --output json` returned `[]`. No provider-native backup has been confirmed in Liara Console |
| Production changes in this pass | No backup, migration, deploy, environment mutation, DNS change or production data write was performed |

The local API source requires migrations 0013–0016, the relevant schema objects and the existing owner membership before `/readyz` succeeds. Worker readiness now checks every relation used by worker jobs and maintenance, as well as migration markers. The deployed image/bundle is stale and must be replaced with the current `server/Dockerfile` image. The current database ledger is missing 0014–0016; do not treat the old image's `/readyz` 200 as a release gate. No production migration or deployment is allowed until a valid provider-native backup is confirmed.

## APK reference parity

The static APK audit and operational acceptance register are maintained in [`apk-reference-parity.md`](./apk-reference-parity.md). The reference has no standard `classes*.dex` entry, no split/nested payload, and its v1 manifest contains no DEX section. ZIP CRCs pass and `jarsigner -verify` reports v1 verified, but Android `apksigner verify` fails the v2 chunked digest check. Treat the artifact as modified/untrusted; it was not installed or executed. Declared components/resources can be inventoried, but runtime flows remain unverified. Surveillance-oriented permissions and components are explicitly marked outside the approved product scope.

## Changes made in this pass

- Hardened root `.dockerignore` so the remote Docker build context excludes Android/Gradle source, local properties, Firebase client config, signing keys and service-account JSON while retaining the server and web build inputs.
- Added `server/test/docker-context.test.mjs` to protect those build-context exclusions.
- Updated `firebase-admin` to 14.5.1 and regenerated the server lockfile; production audit is clean.
- Expanded worker readiness to check all 25 required schema relations as well as migration markers; extracted the worker health server for HTTP-level tests of liveness, pending schema, unavailable DB, and ready state.
- Aligned Android device-login input validation with OpenAPI/backend bounds (username 1–80, password 12–1024) and added boundary tests.
- Added the missing OpenAPI response schema for member create/update responses and an integration assertion that only the documented non-secret fields are returned.
- Documented all four previously undocumented active owner notification routes; normalized allowlist update responses to the public camelCase projection and added end-to-end coverage for allowlist read/update, metadata history and audited deletion. A route-coverage regression now ensures every active registered API route appears in OpenAPI while intentionally disabled legacy routes remain undocumented.
- Added a static APK reference parity matrix and explicit safe-scope decisions in `docs/apk-reference-parity.md`.
- Moved the privacy notice and notification/permission dialog copy into matching Persian and English Android resources; kept `privacy-notice-v2` because this is a translation of the same policy, not a new consent scope.
- Investigated local Git provenance: the target workspace has no `.git`; the declared GitHub repository has only a README; `D:\hirmand\DeviceControl` is a dirty, remote-less predecessor candidate and was left untouched.
- Moved the three flagged Android UI strings into resources, added English translations, documented Persian as the default locale and suppressed the two intentional synchronous preference commits used to persist notification consent before opening OS settings.
- Updated Gradle wrapper to 9.9.3 and reran Android tests, debug assembly and lint successfully.
- Updated README and architecture/deployment documents to reflect member credentials, current notification metadata scope, one-App worker deployment and live migration/backup state.
- Deepened APK integrity inspection: confirmed valid ZIP entry CRCs, ordinary base-APK metadata and no split/nested code payload; v1 signature verifies but includes no DEX entry, while v2 signature verification fails with a chunked SHA-256 mismatch. Updated the parity document with an operational priority/acceptance register and explicit release gates.
- Added exact source-derived regression coverage that the worker's 25-relation readiness inventory equals all `devicecontrol.*` relations used by `DataRequestRepository` (including maintenance SQL), the migration runner and migration 0016. Every relation is individually tested as missing in both `isWorkerSchemaReady` and HTTP `/readyz`. PGlite verifies migrations 0014–0016 recover from partially pre-existing DDL and can be reapplied. Latest focused worker/readiness/migration tests passed 30/30 and PostgreSQL integration passed 36/36. Migration runner checksum/order assertions are static source-contract tests; runtime runner harness remains absent.
- Fixed notification-consent withdrawal so local consent, activation state and pending metadata are cleared before server revocation; aligned manually entered Android package-name validation with the backend's segment grammar. Android 53/53 tests, debug assembly and lint passed.
- Fixed dashboard notification grant/revoke to use the server-returned `acceptedGrantVersion` instead of hardcoding the default disclosure version. Web 53/53 tests and build passed.

## Remaining release blockers

1. Create and verify a provider-native backup of `theglobalinformationnetwork` in Liara Console. Do not expose the private database publicly just to run a workstation backup.
2. After backup, deploy the current source using `liara deploy --path . --platform docker --app mobile-tracker --port 3000 --dockerfile server/Dockerfile` (Liara remote build; local Docker Engine is unavailable).
3. From the newly deployed app container, run `node db/migrate.mjs`. This applies pending 0014–0016 with the existing advisory lock/checksum safeguards. Then verify `/readyz` returns 200 and the worker is no longer paused.
4. Smoke-test owner login, admin/reader login and role restrictions, member create/update/delete, device enrollment, privacy notice acceptance, owner grant/device consent, heartbeat/history, notification metadata opt-in/allowlist, FCM sync command and account pause/revoke behavior.
5. Build the production Android APK only with the user's existing signing keystore supplied through `MOBILETRACKER_RELEASE_STORE_FILE`, `MOBILETRACKER_RELEASE_STORE_PASSWORD`, `MOBILETRACKER_RELEASE_KEY_ALIAS` and `MOBILETRACKER_RELEASE_KEY_PASSWORD`; never generate a replacement key without confirming upgrade/signing continuity.
6. Run physical-device tests for enrollment, Android permission revocation, JobScheduler/Doze behavior, FCM delivery and unlink. No device/emulator was available in this pass.

## Safety status

No secret values, passwords, database URL or signing material were read or printed. Liara environment variable names were inspected only. Production PostgreSQL was queried read-only for migration count/latest version. No production migration/deploy/backup, DNS change, destructive cleanup, Git operation or user-data deletion occurred.

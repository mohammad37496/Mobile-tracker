# Mobile Tracker implementation and validation status

Last reviewed: 2026-11-28. Workspace: `D:\hirmand\my mobile tracker`.

## Product boundary

Transparent management of organization-owned/enrolled Android devices. The active capabilities are `device_health` and optional `selected_notification_metadata`. Health reports bounded device model/version metadata and battery percentage/charging state; `networkTransport` and `appHealth` remain `unknown`. Notification capture is off by default and requires the current privacy notice, separate device consent, local app selection, Android Notification Access and the owner's separate allowlist. Only package/app identity, category, posted time, opaque-key hash and posted/removed state are stored; title, body, sender and notification content are never collected.

Location, installed-app inventory, files, SMS/calls, personal content, app-usage history, microphone/camera and clipboard are outside the product scope. Legacy backend modules/tables may remain for compatibility, but those collection routes are not registered by the product API and unsupported capabilities fail closed.

## Architecture

| Layer | Current implementation |
|---|---|
| Android | Native Kotlin app, owner-password enrollment, independent per-install device credentials encrypted with Android Keystore, mandatory versioned privacy notice, separate health/notification consent, JobScheduler heartbeat and optional FCM data-only sync command |
| Backend | Node.js 24 ESM API, same-origin public pages at `/`, `/features`, `/help`, `/about` and private RTL dashboard at `/dashboard`, private owner/member authentication, account/device authorization, transactional capability gates, rate limiting and security audit |
| Web | Multi-page Persian RTL public product site (landing, features, setup/FAQ and about) plus private device dashboard; same-origin API, short-lived HttpOnly session cookie and CSRF protection |
| Membership | Existing `account_members` roles `owner/admin/reader`; migration 0016 adds scrypt credentials for admin/reader linked by FK to existing membership rows; no parallel account system |
| Database | PostgreSQL, schema `devicecontrol`, additive migrations 0001–0016, SHA-256 migration checksums and advisory-lock migration runner |
| Worker | Independent child process under the same Docker App supervisor; durable data-request queue, lease renewal, retries, retention and fail-closed legacy cleanup |
| Firebase | Firebase Admin FCM sender, encrypted registration tokens (AES-256-GCM), data-only `sync_now` payload; no notification content is sent to Firebase |
| Deployment | One Liara Docker App `mobile-tracker`, `server/Dockerfile`, combined API/Worker supervisor, private PostgreSQL service `theglobalinformationnetwork` |

The active Liara app list contains only `mobile-tracker`; no separate worker app is active. `liara.worker.json` and `server/Dockerfile.worker` are retained legacy split-worker artifacts and are not part of the current deployment path.

## Local validation evidence

| Check | Result | Qualification |
|---|---|---|
| Backend tests | Latest full `npm.cmd test`: 213 tests, 211 passed, 0 failed, 2 intentionally skipped | Includes runtime migration-runner tests, PostgreSQL PGlite integration, 25-relation worker/API readiness checks, complete 16-file migration ledger checks and public/private page route tests |
| Backend dependencies | `firebase-admin` upgraded to 14.5.1; ESM app/messaging imports pass; `npm.cmd audit --omit=dev`: 0 vulnerabilities | Source uses ESM entry points and Node 24; no legacy namespace API is used |
| Web | Latest full suite 58/58 tests, `npm.cmd run build`: success | Includes landing/features/help/about pages, responsive mobile navigation contracts, `/dashboard` private route, local-asset checks, and fail-closed owner grant version handling. Build checks 12 page/module assets; no database URL or browser bearer-token storage |
| Android | Gradle 9.9.3; latest unit suite 53/53; `assembleDebug` success; `lintDebug` success | Includes explicit notification-withdrawal clearing local consent/outbox and package-name validation matching backend grammar. Debug APK rebuilt after these fixes with `-PmobileTrackerApiBaseUrl=https://mobile-tracker.liara.run/v1`; generated `BuildConfig.API_BASE_URL` verified. Current APK: `android/app/build/outputs/apk/debug/app-debug.apk` (3,937,824 bytes; SHA-256 `2F74AE3659C4CE6D1BD6ECBA85CD18297F56EDA20663FA76F80CF6F6B88ED546`). Privacy notice and notification/permission dialogs have Persian/English resources; policy remains `privacy-notice-v2` because only localization changed. No emulator or physical device was available for end-to-end testing |
| Android release | `validateMobileTrackerReleaseConfiguration` intentionally fails without the existing private signing keystore and its four environment variables | The supplied HTTPS `/v1` API URL passed validation; no signing key/password was read or generated |
| Debug API target | The default build still has an empty API URL; the current debug artifact embeds `https://mobile-tracker.liara.run/v1` | The URL is a public endpoint, not a credential. Debug signing is not a production release |
| Docker context | Regression test confirms Android source, local properties, Firebase client config, signing material and service-account JSON are excluded | Docker CLI/Engine is unavailable locally; remote Liara build has not been run |
| Git | PRs [#1](https://github.com/mohammad37496/Mobile-tracker/pull/1), [#2](https://github.com/mohammad37496/Mobile-tracker/pull/2) and [#3](https://github.com/mohammad37496/Mobile-tracker/pull/3) merged; latest observed `main` SHA `a24e8b3f63ad4e2dadbb87476b97f0c7c2122dba` | PR #3 added complete migration-ledger readiness and the first GitHub Actions CI workflow. Its CI run completed successfully: Backend tests and Web tests/build both succeeded. No predecessor repository metadata was copied |

## Live Liara and PostgreSQL evidence

| Item | Observed state |
|---|---|
| Liara app | `mobile-tracker`, `ACTIVE`; release `v17` deployed from GitHub `main` SHA `fcb2c2753e14016e9a51ee40c8b4d9a8e7ece9b9` (2026-11-28 23:09 UTC); API started and Worker remains safely paused |
| PostgreSQL service | `theglobalinformationnetwork`, `OK`; app can connect over its private network |
| App environment | 13 variable names are configured, including database, JWT, owner, web origin and Firebase/FCM settings; values were not read or printed |
| Container runtime | Node.js 24.22.3 |
| `/healthz` | HTTP 200 |
| `/readyz` | HTTP 503 with `{"status":"not_ready","error":"schema_migrations_pending"}` from release v17; this is the expected fail-closed result until migrations 0014–0016 are applied |
| Public and dashboard routes | Live `/`, `/landing.css`, `/public-pages.css`, `/features`, `/help`, `/about`, `/dashboard`, `/app.js`, `/styles.css` and dashboard modules return HTTP 200. Persian RTL page titles and content verified; previous 404s are resolved |
| Production migration ledger | Read-only query of `devicecontrol.schema_migrations` confirms exactly 13 rows: `0001`–`0013`, including `0012_device_sync_controls.sql`; 0014, 0015 and 0016 are pending |
| Deployed source | Release v17 was built by Liara remote Docker builder from merged `main` SHA `fcb2c2753e14016e9a51ee40c8b4d9a8e7ece9b9`; image build and release creation succeeded |
| Worker log | Release v17 reports API listening on port 3000 and `Worker paused (schema_migrations_pending)`; worker does not process jobs against the incomplete ledger |
| Backup | `liara db backup list --name theglobalinformationnetwork --output json` returned `[]`. `liara db backup create` failed because the PostgreSQL service is private and not reachable through the CLI backup flow. No provider-native backup has been confirmed in Liara Console |
| Production changes in this pass | App release v17 was deployed. No backup, migration, environment mutation, DNS change or production database data write was performed |

The deployed v17 API and worker readiness require every migration marker in the checked-in ledger from `0001` through `0016`, all 25 required relations and the existing owner membership before `/readyz` succeeds. A regression test compares the readiness ledger exactly to every checked-in migration filename. The production database has only `0001`–`0013`, so `/readyz` returns 503 and the Worker remains paused by design. This release updated the app image and public pages only; no migration was run. Do not run `node db/migrate.mjs` until a successful provider-native backup is visible in Liara Console.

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
- Investigated local Git provenance: the target workspace initially had no `.git` and the declared GitHub repository had only a README; published the complete source and merged PR #1. `D:\hirmand\DeviceControl` remains an unrelated dirty, remote-less predecessor candidate and was left untouched.
- Moved the three flagged Android UI strings into resources, added English translations, documented Persian as the default locale and suppressed the two intentional synchronous preference commits used to persist notification consent before opening OS settings.
- Updated Gradle wrapper to 9.9.3 and reran Android tests, debug assembly and lint successfully.
- Updated README and architecture/deployment documents to reflect member credentials, current notification metadata scope, one-App worker deployment and live migration/backup state.
- Deepened APK integrity inspection: confirmed valid ZIP entry CRCs, ordinary base-APK metadata and no split/nested code payload; v1 signature verifies but includes no DEX entry, while v2 signature verification fails with a chunked SHA-256 mismatch. Updated the parity document with an operational priority/acceptance register and explicit release gates.
- Added exact source-derived regression coverage that the worker's 25-relation readiness inventory equals all `devicecontrol.*` relations used by `DataRequestRepository` (including maintenance SQL), the migration runner and migration 0016. Every relation is individually tested as missing in both `isWorkerSchemaReady` and HTTP `/readyz`. PGlite verifies migrations 0014–0016 recover from partially pre-existing DDL and can be reapplied. Latest focused worker/readiness/migration tests passed 30/30 and PostgreSQL integration passed 36/36. Migration runner checksum/order assertions are static source-contract tests; runtime runner harness remains absent.
- Fixed notification-consent withdrawal so local consent, activation state and pending metadata are cleared before server revocation; aligned manually entered Android package-name validation with the backend's segment grammar. Android 53/53 tests, debug assembly and lint passed.
- Fixed dashboard notification grant/revoke to use the server-returned `acceptedGrantVersion` instead of hardcoding the default disclosure version. Web 53/53 tests and build passed.
- Added the public Persian RTL product page at `/` with product overview, safe capabilities, consent/privacy explanation, onboarding steps and private-dashboard links. Moved the private dashboard route to `/dashboard`; the API remains same-origin under `/v1`. Web 55/55 tests and build passed.
- Added public `/features`, `/help` and `/about` pages with Persian RTL content, mobile dropdown navigation, installation/consent guide and FAQ. The pages describe only implemented product capabilities and explicitly identify unsupported surveillance features as out of scope. Web 58/58 tests and 12-asset build passed; backend 213 tests (211 passed, 2 intentionally skipped) and static-route regression passed.
- Fixed API and Worker readiness to require the complete ordered migration ledger `0001`–`0016`, including `0012`; added exact directory/ledger parity coverage. PR #3 merged as `a24e8b3f63ad4e2dadbb87476b97f0c7c2122dba`; GitHub Actions CI passed both Backend tests and Web tests/build jobs.
- Deployed release `v17` from merged `main` SHA `fcb2c2753e14016e9a51ee40c8b4d9a8e7ece9b9` using Liara's remote Docker builder. Live root, stylesheets, feature/help/about pages, dashboard and its JavaScript modules all return 200; `/healthz` is 200, public privacy-notice version is `privacy-notice-v2`, and unauthenticated owner/session endpoints return 401. `/readyz` returns the expected 503 while migrations 0014–0016 are pending; Worker logs confirm `schema_migrations_pending` pause. No DB migration or data write occurred.

## Remaining release blockers

1. Create and verify a provider-native backup of `theglobalinformationnetwork` in Liara Console. Do not expose the private database publicly just to run a workstation backup.
2. After backup, run `liara app shell --app mobile-tracker --command 'node db/migrate.mjs'` against the already deployed v17 container. This applies pending 0014–0016 with the existing advisory lock/checksum safeguards.
3. Verify the production ledger is exactly 0001–0016, `/readyz` returns 200, Worker no longer logs `schema_migrations_pending`, and `account_member_credentials` exists. Then smoke-test owner login, admin/reader login and role restrictions, member create/update/delete, device enrollment, privacy notice acceptance, owner grant/device consent, heartbeat/history, notification metadata opt-in/allowlist, FCM sync command and account pause/revoke behavior.
4. The Liara CLI warned that the default `mobile-tracker.liara.run` subdomain is valid for one week after first deployment. Add a custom domain in Liara Console for a stable production address; no custom domain or DNS change has been configured.
5. Build the production Android APK only with the user's existing signing keystore supplied through `MOBILETRACKER_RELEASE_STORE_FILE`, `MOBILETRACKER_RELEASE_STORE_PASSWORD`, `MOBILETRACKER_RELEASE_KEY_ALIAS` and `MOBILETRACKER_RELEASE_KEY_PASSWORD`; never generate a replacement key without confirming upgrade/signing continuity.
6. Run physical-device tests for enrollment, Android permission revocation, JobScheduler/Doze behavior, FCM delivery and unlink. Preserve the connected test phone; do not unlink/reset it until the user confirms final acceptance.

## Safety status

No secret values, passwords, database URL or signing material were read or printed. Liara environment variable names were inspected only. Production PostgreSQL was queried read-only for migration count/latest version. A provider backup was attempted through Liara CLI but failed because the database is private; the backup list remains empty. No production migration/deploy, DNS change, destructive cleanup or user-data deletion occurred.

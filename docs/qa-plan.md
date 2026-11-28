# QA and release validation plan

## Android

- Fresh install, enrollment approval, device rename/unlink and re-enrollment.
- Every capability starts disabled; grant/deny/revoke Android permission and verify UI/server state.
- The local per-device pause switch, account-wide owner pause and per-capability revocation stop collection. Verify pause/resume version conflicts, owner-only authorization, recent-auth requirement for resume, server-side rejection of every device ingestion route, and Android fail-closed behavior when `accountPaused` is missing. Verify notification listener/outbox lock behavior, 30-day local expiry, max-20 selected packages, fresh server gate immediately before POST and 403 cleanup.
- JobScheduler retry/stop behavior under airplane mode, captive portal, DNS failure, TLS failure, clock skew and process death.
- Android API-level matrix for notification-listener settings, package visibility and Android background scheduling. Location, installed-app inventory and file transfer are out of scope and their permissions/UI/client helpers must remain absent.
- Verify public privacy-notice version discovery before login: unavailable API or version mismatch must keep sign-in and collection controls disabled; verify an older local receipt triggers the current English notice.
- Explicit API coverage: 26/28 baseline, 29/30 background-location/package-visibility transitions, 33/34 notification/foreground-service changes, and 36/37 job quotas/target behavior.
- Verify notification title/text/extras/attachments never enter persistent storage, local queues, crash reports or server requests.
- Verify no sensitive data in logcat, crash reports, backups, exported components or app-switcher previews.

## API and persistence

- Enrollment challenge expiry, one-time use, brute-force limits and account binding.
- Access/refresh expiry, atomic rotation, replay of old refresh token, concurrent refresh race and immediate device-generation revocation.
- Capability ingestion rejected unless owner grant and device consent are both active; reported OS permission remains advisory and the app must independently check Android permission.
- Installed-app snapshot is limited to packages visible to the app, has a strict 500-item cap, and rejects usage history, APK paths and unknown fields; stale snapshot sequence cannot replace newer state.
- Notification metadata requires the owner package allowlist, owner grant, device consent and OS notification access; title/body/sender/attachments/raw extras are rejected, and clearing the allowlist stops ingestion immediately.
- Cross-account and cross-device IDOR tests for every read/write route.
- Duplicate event IDs under concurrent submission, out-of-order sequence, oversized payload, unknown schema fields and malformed timestamps; verify sequence advancement and insert share one database transaction.
- Rate limits per account/device/IP under concurrent load and bounded pagination; verify shared-store behavior across API instances.
- Database transaction failure, migration rollback/forward, backup restore and deletion retry.
- Retention windows are based on server receive time; verify API/export filtering and bounded physical cleanup while retaining the latest app/health snapshot per device.
- Terminal export/deletion failure remains visible; verify explicit audited operator requeue after the dependency is restored and confirm enqueue/requeue is never reported as completion.
- Upload intent expiry, wrong-device/account use, missing capability grant, digest/size/MIME mismatch and object deletion verification.
- Notification allowlist cross-account/role checks, stale version handling, duplicate event replay and concurrent sequence advancement.

## Web dashboard

- Role matrix (owner/admin/reader), CSRF/XSS, session expiry and re-authentication for destructive actions.
- Capability toggle reflects server state and does not imply Android permission is granted.
- Device revoke is immediate and cannot be undone with an old token.
- Export/delete workflow status and failure recovery are visible.
- Data-request history uses stable cursor pagination; loading, empty, 401, 403, 409, 410 and 503 states remain distinguishable.

## Release criteria

- All critical and high security tests pass.
- No unresolved privacy blocker or undocumented collection.
- API contract validation and migration tests pass.
- Supported Android versions and OEM background limitations are documented.
- QA evidence includes build SHA, test command, result, environment and known limitations.

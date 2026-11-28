# Mobile Tracker threat model

## In-scope assets

- Private owner identity, account membership and browser session.
- Per-installation device identity and encrypted rotating device credentials.
- Device-health consent, owner grant and pause state.
- Versioned privacy notice receipt and selected-notification metadata consent/allowlist.
- Manufacturer/model/Android metadata, battery snapshots and last-seen timestamps.
- Battery history, derived dashboard alerts and security audit records.
- Notification package/category/time/lifecycle metadata and opaque-key hash; never notification content.

## Trust boundaries

1. Android device to API over untrusted networks.
2. Browser dashboard to same-origin API; browser state and XSS are untrusted.
3. API service to PostgreSQL.
4. Account and device ownership boundaries.
5. Owner grant versus device consent and Android execution/permission state.

## Principal threats and controls

| Threat | Required controls |
|---|---|
| Stolen device credential | Android Keystore encryption, hash-only server storage, refresh rotation/reuse detection, generation checks, per-device family revocation and short access-token lifetime |
| Concurrent refresh from foreground/background | One process-wide credential-operation lock; regression test with two independent DeviceSession instances |
| Ambiguous refresh response or network loss | Preserve encrypted credentials, mark refresh outcome uncertain, stop replaying the old token and require fresh owner-password login; never silently erase the only local recovery credential |
| Re-enrollment restores old consent | Reset device-health consent to disabled and increment its state version on re-enrollment/revocation; require a fresh explicit opt-in |
| Cross-account/device IDOR | Derive account from authenticated principal and enforce account/device predicates in repository queries; negative tests for owner reads and device writes |
| Owner-password brute force | Scrypt hash, timing-safe comparison, generic errors and bounded PostgreSQL-backed public-route rate limits |
| CSRF/session theft | HttpOnly SameSite session cookie, Secure in production, double-submit CSRF token, exact production origin and short-lived JWT |
| Collection after pause/revocation | Fail closed on missing server state; re-fetch capability before collection; listener/outbox lock clears local pending metadata; PostgreSQL transactions gate heartbeat and notification ingestion |
| False online/health claims | Online is last heartbeat within 45 minutes, not real-time; `networkTransport` and `appHealth` remain `unknown` because they are not measured |
| Secret leakage | Keep DB/JWT/password-hash secrets server-side; never include `.env`, private signing keys, passwords or token plaintext in APK/browser assets/logs |
| Excessive collection | Strict allowlisted device-health and notification metadata schemas; no notification content, location, app inventory, file, SMS/call, media or arbitrary event collection |

## Legacy backend surface

The server/schema still contains legacy location, installed-app and file-related modules. The product route registry explicitly disables those APIs, and Android no longer includes their collection actions, location permissions or client API methods. Notification metadata is active only as a separate opt-in capability and rejects content fields. Keep these exclusions covered by API registration tests.

## Security invariants

- A revoked device and all its credential families cannot authenticate.
- Each installation has an independent device ID and credential family.
- The owner account can read only its own devices and battery history.
- Device-health ingestion requires active account state, owner grant, device consent and a non-paused device/account.
- Re-enrollment or unlink never silently reactivates device consent.
- A duplicate/stale heartbeat cannot roll back the latest snapshot or sequence.
- Browser login fails closed if owner/JWT/origin configuration or active owner membership is unavailable; `/healthz` remains independent from `/readyz`.
- Logs and error responses never expose passwords, bearer/refresh tokens, secret values or raw request bodies.
- The 15-minute heartbeat is best-effort; Doze/OEM scheduling delays are surfaced through last-seen state, never described as real-time.

## Release gates

- Android unit tests, Debug build and lint pass on the final source state.
- Backend unit, HTTP and PGlite integration tests pass on the final source state.
- OpenAPI response contracts match implemented route behavior.
- Secret/dependency checks pass; production secrets and signing key are configured only in secure secret storage.
- Native PostgreSQL/TLS, Liara deploy/runtime, domain integration and real-device multi-install tests are verified separately before claiming production readiness.

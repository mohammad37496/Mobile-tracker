# Privacy, transparency and retention

## Product data boundary

Mobile Tracker is a transparent, consent-based organization device-management system. The current active capabilities are device health and selected notification metadata only.

The Android client sends only:

- Enrollment and consented-heartbeat metadata: manufacturer, model, Android version/SDK and app version. Metadata is stored alongside each battery snapshot; the dashboard highlights only differences between consecutive snapshots. Both are retained with the 30-day device-health history.
- Heartbeat metadata: request ID, monotonic sequence and observed timestamp.
- Battery health: percentage and charging state, only while both the owner grant and device consent are active.
- Network transport and application-health telemetry are outside product scope: the API rejects these fields and new snapshot rows keep the legacy nullable columns NULL.

For selected notifications, the Android listener may send only the selected app's package name and bounded display label, Android notification category, posted time, SHA-256 hash of the opaque notification key and active/removed state. It never reads notification extras, title, text, sender, images or attachments. Capture requires separate device consent, Notification Access, local app selection (max 20), owner allowlist and a fresh server gate. The client does not collect location, installed-app inventory, files, SMS/calls, contacts, media, microphone/camera data or arbitrary device events. It does not request permissions for excluded categories. Legacy server modules/tables may remain, but the product API route registry explicitly disables excluded collection routes.

## Consent and stop controls

- The dashboard owner grant and the device's explicit consent receipt are separate gates; neither substitutes for the other.
- A device must re-confirm health consent after re-enrollment or unlink/re-login. A prior receipt must not silently restore collection.
- The app checks account pause and re-fetches the exact server capability immediately before reading battery state. The API transaction is the final write gate.
- Notification listener writes and local outbox cleanup share a process lock; pause/revoke/gate loss clears pending events. The server transaction independently re-checks current notice, account pause, owner grant, device consent, OS permission state and owner allowlist.
- The local device pause stops collection and scheduled work on that device. The owner can also pause collection account-wide; resuming requires recent authentication.
- Unlink revokes the device and all credential families server-side before local credentials and scheduled work are cleared.

## Retention

- Device snapshots/history: maximum 30 days from server receipt time, retaining the latest snapshot per device.
- Selected notification metadata: maximum 30 days from server receipt time; the Android pending outbox also prunes events older than 30 days before reads and writes.
- The dashboard's online indicator means a successful heartbeat was received within 45 minutes; it is not a real-time connection guarantee.
- Low-battery (20% or less) and offline alerts are currently derived in the dashboard from the latest device state and refresh periodically; they are not a separate durable alert/event service.
- Security audit events are retained according to the operational audit policy and redacted on account deletion.
- Provider-managed PostgreSQL backups are outside application deletion; backup retention must be configured and verified separately by the deployment operator.

## Legacy backend boundary

The existing server/schema still includes legacy location, installed-app and file-related modules. These are not part of this product's scope: Android UI actions, API client methods and location permissions have been removed, and the API route registry disables the related product routes. Installed-app ingestion and read routes are explicitly unregistered. However, the current worker retention logic preserves the latest old installed-app snapshot; existing rows may remain until an owner-approved purge can be planned after a verified backup. Do not enable legacy modules or infer that schema presence means the feature is active. Notification metadata is the only notification capability exposed by the product API; it is strictly metadata-only and opt-in.

## Observability

Operational logs may include request ID, route template, status, latency and error class. They must not include passwords, access/refresh tokens, enrollment secrets, battery payload bodies or other personal device content. Secret values must never be copied into source, APKs, browser assets or diagnostic output.

# Product scope and capability policy

## Product intent

Provide a transparent, consent-based management system for organization-owned or organization-assigned Android devices. The dashboard is scoped to the authenticated organization account and its owner/admin/reader memberships; it is not a covert employee, family, or third-party surveillance tool. Each person using an enrolled device sees and accepts the current notice before sign-in.

## Capability catalogue

| Capability | Data collected | User action and permission | Default |
|---|---|---|---|
| Device registration | Random installation ID, model/manufacturer, Android version, app version | User signs in and confirms this device | Off until confirmed |
| Device health | Last check-in, manufacturer/model/Android/app version, battery percentage and charging state; network/app-health fields fixed `unknown` | Current privacy notice, separate device consent and owner grant | Off |
| Selected notification metadata | Selected app package/label, Android category, posted time, opaque-key hash and active/removed lifecycle only | Separate in-app consent, Android Notification Access, local selection (max 20) and owner allowlist | Off |
| Security audit | Safe account/device administration actions, outcomes and bounded metadata | Account-scoped read-only access by owner/admin/reader; no raw request bodies or secrets | Minimal events on |

## Explicit exclusions

- Audio, microphone, call recording or live listening.
- Camera capture, hidden screenshots, screen streaming or covert remote control.
- SMS, call-log, contact, clipboard, private message or authentication-secret collection.
- Keylogging, credential/token extraction, app hiding, anti-uninstall tricks, forced boot persistence, root exploitation, permission bypass or evasion of Android background limits.
- Uploading files without an explicit per-file user selection.
- Location, installed-app inventory and user-selected file transfer in the current release; no related Android permission is requested and product API routes remain disabled.
- Notification title/text, sender identity, extras, images, attachments or private message content.

## Consent state machine

Each active capability has its own state: `disabled`, `pending_permission`, `enabled`, `permission_denied`, `paused`, or `revoked`. The app must display the current state, last successful collection time, data categories, and a direct disable action. A server-side capability grant never substitutes for Android permission or explicit device consent. The current notice is `privacy-notice-v2`; a content change requires a new version and server configuration.

## User controls

- Pause all collection immediately.
- Disable one capability without disabling others.
- Inspect recent data sent to the server.
- Revoke this device's server credential and unlink the device.
- Request export and deletion of account/device data.

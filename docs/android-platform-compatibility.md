# Android platform compatibility

## Supported collection boundary

The Android client is limited to explicit, visible, user-authorized collection of:

- Manufacturer, model, Android version/SDK and app version at enrollment.
- Battery percentage and charging state while device-health consent and the owner grant are active.

The client does not request location, contacts, SMS/call logs, notification access, installed-package inventory, broad storage/media access, accessibility, device-admin, microphone or camera permissions. It does not collect network transport or application health; the server-required heartbeat fields are sent as the literal value `unknown`.

The server repository still contains optional legacy capability routes/schema inherited from an earlier codebase. They are not implemented in the Android client or dashboard and must not be granted or configured for this product.

## Background execution

- `minSdk 26`, `targetSdk 37` and `compileSdk 37` are current build settings, not a final OEM support promise.
- JobScheduler is used for network-constrained heartbeat work. The normal target is 15 minutes; adaptive backoff may extend it after transient failures.
- Persisted jobs survive reboot when the app declares `RECEIVE_BOOT_COMPLETED`; this does not guarantee exact execution time.
- Doze, standby buckets, battery saver, OEM process management and network availability may delay or defer work. The dashboard must display the last successful heartbeat rather than imply real-time tracking.
- The app must cancel scheduling when local pause, account pause, owner grant or device consent is disabled. It must re-fetch server capability state immediately before reading battery data and the server remains the final ingestion gate.

## Credential and permission constraints

- Owner passwords are used only for the explicit login request and are never persisted.
- Device access/refresh credentials are encrypted with AES-GCM using a non-exportable Android Keystore key; refresh rotation and replay detection remain server-enforced.
- Battery state does not require a runtime permission. Do not add location, notification, media or package-visibility permissions to support the current product.
- Release builds require a private signing key and a configured HTTPS `/v1` API URL; debug APKs are not production releases.

## Official platform references

- [Persistent background work](https://developer.android.com/develop/background-work/background-tasks/persistent)
- [JobScheduler reference](https://developer.android.com/reference/android/app/job/JobScheduler)
- [Android Keystore](https://developer.android.com/privacy-and-security/keystore)
- [Doze and App Standby](https://developer.android.com/training/monitoring-device-state/doze-standby)

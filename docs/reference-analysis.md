# Reference APK — static analysis findings

## Scope and provenance

| Item | Observed value |
|---|---|
| Local reference | `reference/app.apk` |
| SHA-256 | `d56fdb9f42beb123595f809d4c206efbfdd58f9436064f9bff4f5673195c8f77` |
| Size | 9,423,383 bytes |
| REA | `rea-agents@6.7.0` |
| Analysis mode | Static only; APK was not installed, launched or connected to a device |
| ZIP integrity | `ZipFile.testzip()` returned no damaged entry; no encrypted ZIP entries |

REA's artifact inventory completed and recorded 515 artifact nodes / 563 occurrences. It reports 562 ZIP entries and 10,079,680 uncompressed bytes. There are 17 case-insensitive resource-path collisions (for example `res/2f.xml` and `res/2F.xml`); REA `extract-artifact` therefore refused bulk extraction on Windows. The selected native ELF files were read individually with Python's ZIP reader and inspected separately by REA. No archive entry was modified.

## Integrity and code-availability findings

<badge color="warning">Do not treat this APK as a trusted installable build</badge>

- `apksigner verify --verbose --print-certs` returned **DOES NOT VERIFY**. APK Signature Scheme v2 reported a `CHUNKED_SHA256 digest mismatch` (expected and actual digests differ).
- The embedded signing certificate is self-issued: `CN=Mobile Monitoring 25-09-2026-12-27-56, O=Android Monitoring, C=FR`; SHA-256 fingerprint `ED:91:CE:9C:40:81:19:E3:DF:73:10:FB:EF:2E:7A:D1:B4:77:A6:D6:AF:81:58:22:F1:73:A7:65:2B:CF:E3:04`. A self-issued certificate does not establish publisher identity.
- Strict JAR verification also reports an invalid certificate chain and entries that are signed in `JarFile` but not in `JarInputStream`. The v2 digest mismatch is the decisive APK verification failure.
- The ZIP contains no `classes.dex`, `classes2.dex`, `.dex`-named entry, JAR, or recognized DEX magic. The manifest nevertheless declares `com.app.activity.MyApp` and dozens of `com.app.*` classes. This is a major packaging anomaly. It could reflect an incomplete/repacked artifact or a non-standard code-loading design, but the available bytes do not establish which explanation is correct.
- No DEX means Java/Kotlin class and method reconstruction cannot currently be completed from this file. Do not infer that a declared service actually runs just because its name is present.

## Package and manifest inventory

| Field | Observed value |
|---|---|
| Package | `monitor.phone062026` |
| Version name / code | `162` / `525` |
| minSdk / targetSdk / compileSdk | `23` / `34` / `34` |
| Application class | `com.app.activity.MyApp` |
| Resource app name | `Mobile Tracker Free` |
| Launcher-facing label | `Wi-Fi Service` |
| Manifest component counts | 23 activities, 1 activity-alias, 41 services, 16 receivers, 2 providers |
| Declared `uses-permission` count | 55 |

Application attributes include `allowBackup=false`, `largeHeap=true`, `extractNativeLibs=false`, and `requestLegacyExternalStorage=true`.

### Exported components and protected system bindings

- `FirstActivity`, `FirstActivityAlias` (the `MAIN`/`LAUNCHER` alias), and `MainActivity` are exported without a component permission.
- `AccessService` is exported and protected by `BIND_ACCESSIBILITY_SERVICE`.
- `NotificationListener` is not exported and is protected by `BIND_NOTIFICATION_LISTENER_SERVICE`.
- `PolicyActivate$PolicyAdmin` is a non-exported device-admin receiver protected by `BIND_DEVICE_ADMIN`.
- Firebase's `FirebaseInstanceIdReceiver` is exported but protected by `com.google.android.c2dm.permission.SEND`; AndroidX `ProfileInstallReceiver` is exported but protected by `android.permission.DUMP`.
- `BootReceived` declares `BOOT_COMPLETED`; `CallReceived` declares `PHONE_STATE` and `NEW_OUTGOING_CALL`. `SMSReceived`, `AppsReceived`, `LocationReceived`, `ScreenOFFReceived` and related receivers are declared, but no static intent filter was present for them in the decoded manifest. They may be dynamically registered or unused; code is unavailable to decide.

### Permission groups

The 55 declarations include:

- **Location:** `ACCESS_COARSE_LOCATION`, `ACCESS_FINE_LOCATION`, `ACCESS_BACKGROUND_LOCATION`.
- **SMS/telephony:** `READ_SMS`, `RECEIVE_SMS`, `RECEIVE_MMS`, `SEND_SMS`, `READ_CALL_LOG`, `PROCESS_OUTGOING_CALLS`, `CALL_PHONE`, `READ_PHONE_NUMBERS`, `READ_PHONE_STATE`.
- **Personal information:** `READ_CONTACTS`, `GET_ACCOUNTS`, `READ_CALENDAR`.
- **Camera/audio:** `CAMERA`, `RECORD_AUDIO`, `MODIFY_AUDIO_SETTINGS`, `FLASHLIGHT`.
- **Storage/app inventory:** `READ_EXTERNAL_STORAGE`, `WRITE_EXTERNAL_STORAGE`, `MANAGE_EXTERNAL_STORAGE`, `READ_MEDIA_IMAGES`, `READ_MEDIA_VIDEO`, `QUERY_ALL_PACKAGES`, `REQUEST_DELETE_PACKAGES`, `PACKAGE_USAGE_STATS`.
- **Background/system behavior:** `RECEIVE_BOOT_COMPLETED`, `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, `SCHEDULE_EXACT_ALARM`, `WAKE_LOCK`, `SYSTEM_ALERT_WINDOW`, `DISABLE_KEYGUARD`, `REBOOT`, `ACCESS_SUPERUSER`.
- **Foreground services:** `FOREGROUND_SERVICE` plus `FOREGROUND_SERVICE_DATA_SYNC`, `_LOCATION`, `_CAMERA`, `_MICROPHONE`, and `_MEDIA_PROJECTION`.
- **Network/Firebase/ads:** `INTERNET`, network/Wi-Fi state and change permissions, FCM receive, advertising ID and attribution permissions.

The special binding permissions on the Accessibility, Notification Listener and Device Admin components are service/receiver protection declarations, not ordinary runtime prompts.

## Capability evidence matrix

Confidence below distinguishes evidence of an *advertised or declared capability* from proof of the runtime implementation. Without DEX, code paths and actual data collection remain unverified.

| Capability indicated by the reference | Evidence in this APK | Confidence in intended capability | Decision for the new product |
|---|---|---:|---|
| Device registration and web management | `LoginActivity`, `ConfigPhoneActivity`, terms screens, device-name strings, web portal URLs | High | Rebuild as explicit one-time enrollment and owner dashboard |
| Location tracking | Five location-related services, location receiver, foreground-service location declarations, foreground/background location permissions, “allow always” resource text | High | **EXCLUDED.** No location collection, location permission, service, API route or export field in the current product. |
| Installed-app inventory / usage | `QUERY_ALL_PACKAGES`, `PACKAGE_USAGE_STATS`, `AppsReceived`, `AppsUsageTimeAlarmReceived`, large call-recorder package list | High | **EXCLUDED.** No inventory or usage telemetry. Android package visibility is limited to the local user-selected notification-app picker; only explicitly selected package identifiers are sent as the notification allowlist, never a full inventory. |
| Notification content collection | `NotificationListener` + binding permission; resource text explicitly lists messaging apps and notification contents | High | Current product permits only opt-in selected-app metadata: package name, bounded app label, category, timestamp, opaque-key hash and active/removed state. Never notification title, body, sender, people, images or message content. |
| Accessibility-based message/UI reading | `AccessService`, `BIND_ACCESSIBILITY_SERVICE`, `canRetrieveWindowContent=true`, `canPerformGestures=true`, event mask `0x383d`, flags `0x53`; resource text names instant messaging, call recording, live viewing, app blocking and web history | High | Exclude accessibility harvesting entirely |
| Automatic screenshots / screen viewing | `ServiceScreenshotAuto`, `ServiceScreenshotRoot`, `ServiceScreenshotRemoteRoot`, `UploadScreenService`, `ScreenRemoteService`, `LiveRTCScreenService`; `mediaProjection` service declarations; resource text says screenshots default to every two hours | High | Exclude automatic or remote screenshots and screen streaming |
| Remote camera | `ServiceTakePictureRemoteVersion1/2`, `ServiceTakePicturePasswordFailed`, `UploadPictureRemoteService`, camera FGS declarations and `CAMERA` permission | High | Exclude remote camera capture |
| Audio and call recording | `AudioRecordService`, `RecordCallService`, `UploadCallService`, `UploadRecordAudioService`, `LiveRTCVideoAudioService`, microphone FGS declarations; resource text describes call/ambient audio | High | Exclude microphone and call recording |
| Remote file explorer / broad file upload | `FileExplorerRemote`, `UploadDataFileExplorer`, `GetDataRootService`, broad storage permissions | Medium–high | **EXCLUDED.** No file picker upload, file browsing, file transfer, storage permission or export of legacy file records. |
| Clipboard monitoring | `ClipboardService` and explicit clipboard mention in the terms disclosure | Medium–high | Exclude |
| SMS command channel | `SMSReceived`, `SEND_SMS`/SMS receive permissions and resource text asking for a password used to send SMS commands | High for advertised feature; command grammar unknown | Exclude; use authenticated, revocable API commands instead |
| Device-admin control | `PolicyActivate$PolicyAdmin`; `res/pO.xml` declares `watch-login`, `reset-password`, `force-lock`, `wipe-data`, `disable-camera`; resource text describes lock/wipe/camera blocking | High | Exclude device-admin authority and destructive remote controls |
| Hidden app / notification concealment | resource `name_hide_app = Wi-Fi Service`, “application icon is hidden” text, dial code `*1234*`, strings for hiding app/system notifications and removing traces | High | Explicitly prohibited in the new product; visible app identity and status are required |
| Web history and app/site blocking | Accessibility resource text explicitly describes retrieving browser history and blocking websites/apps | High for advertised feature | Exclude |
| Live audio/video transport | `libjingle_peerconnection_so.so`, `LiveRTCVideoAudioService`, `LiveRTCScreenService` | Medium–high | Exclude live surveillance streams |

### Accessibility and device-admin resource details

- Accessibility resource `res/hs.xml` sets `canRetrieveWindowContent=true`, event mask `0x383d`, flags `0x53`, generic feedback and a 100 ms notification timeout. The API-24 resource `res/lD.xml` additionally sets `canPerformGestures=true`.
- Device-admin resource `res/pO.xml` declares five policies: watch login, reset password, force lock, wipe data and disable camera. These are much broader than the new product's required device-health and consent-based reporting scope.

## Native payload inventory

All seven ELF artifacts are 32-bit ARM (`ELF32`, `e_machine=40`, `ARM`) under `armeabi-v7a`:

| APK path | Size | SHA-256 | Static interpretation from filename only |
|---|---:|---|---|
| `lib/armeabi-v7a/libamr.so` | 127,500 | `824b7359d0fb555bbb0b6e19aa025c66e5b938d0dea0af065a25006ed57fb46f` | AMR codec name; use not proven |
| `lib/armeabi-v7a/libca.so` | 11,108 | `825544794a07adbf90b32568d229f627dfcec2441198fd057afa0f2a9f8edcfc` | Unknown from filename |
| `lib/armeabi-v7a/libcb.so` | 3,496 | `5bcc988014ddc069b75492fad1e2181330e0c7be8012f69c1a73d86561cc7a23` | Unknown from filename |
| `lib/armeabi-v7a/libdatastore_shared_counter.so` | 4,416 | `716c5d8d2cac8ca0edf65da8f139c7886b726ac79d542a14edeb94994ba6d3dc` | Shared counter helper name |
| `lib/armeabi-v7a/libjingle_peerconnection_so.so` | 6,532,768 | `77ebc67213f34230e6b834f5f9c1e46880c8bbb9ac449c54ec3e2e50156df3f2` | WebRTC/Jingle-style native transport name |
| `lib/armeabi-v7a/liblame.so` | 146,572 | `8fc4f3f10969e691ca2db357bf753cc4b597fc43ebc2180811decacd2ee4c254` | LAME/MP3 codec name; use not proven |
| `assets/sqlite3.armv7-pie` | 877,144 | `e484a9fa1d2139bcb4a00617fe77b9d463b4288d97c7307c1e7c976b83c6e63e` | Embedded ARM SQLite executable |

REA `inspect-artifact` completed for all seven extracted ELF files. REA `inspect-binary-layout` could not provide a deeper native dossier on this Windows host; Ghidra is not configured. Names and linked-library presence do not prove a particular recording or streaming path.

## Network and service configuration strings

These are embedded resource values, not observed live requests:

| Resource | Value |
|---|---|
| `my_url` | `https://mobile-track-data.com/` |
| `my_url_other` | `https://mobile-tracker-free.com/scriptsV5/` |
| Web portal | `https://mobile-tracker-free.com/` |
| Firebase Realtime Database URL | `https://myappmobile-537f7.firebaseio.com` |
| Firebase Storage bucket | `myappmobile-537f7.firebasestorage.app` |
| FCM sender ID | `38496474107` |
| Firebase Android app ID | `1:38496474107:android:58bbd0c71dca033a3ab15e` |

Localized portal domains (`.de`, `.es`, `.fr`, `.it`, and `br.`) also appear in resources. Firebase messaging services/receivers and the Firebase initialization provider are declared. The actual request routes, database paths, JSON schemas, authentication exchange, token storage and synchronization conflict rules cannot be recovered from strings alone. The embedded Firebase API key is intentionally not reproduced here.

## Data categories disclosed by the reference

The English terms resource says that, if enabled, the app may collect SMS/MMS, calls, locations, photos, applications, calendar, contacts, website history, clipboard, notifications, social-network messages, call audio and ambient audio/video, and send data to the portal over HTTPS. A separate terms resource states that use is conditioned on owning the device, obtaining explicit written consent from the owner and all users, or being the legal guardian. This disclosure is evidence of the vendor's stated consent model; it does not establish how every capability is implemented or whether the installed user actually consented.

The resource set also advertises automatic screenshots every two hours, hidden-app launch by dial code, hidden system notifications, SMS command password, live viewing and call recording. Those features are deliberately excluded from the new product.

Additional resource evidence:

- `name_hide_app` resolves to `Wi-Fi Service`; `name_package_download_app` resolves to `com.mtf.app`. The resource text says the app icon is hidden and gives `*1234*` as the way to reopen it.
- Setup text instructs the user to pull down a “Mobile Tracker Free” image to lock the app and pull it up to remove the app from history. Separate settings text explicitly describes hiding system notifications and notifications for the app.
- Resource text says root access can retrieve messages from multiple social networks and send them to the web interface at a default four-hour interval. This is an advertised root-dependent capability, not proof that root access is present on any particular device.
- The device-admin explanation says administrator rights are used to prevent app shutdown and remotely lock the phone, erase data or block the camera. The decoded policy XML independently declares `watch-login`, `reset-password`, `force-lock`, `wipe-data` and `disable-camera`.

## Android-version constraints relevant to the reference

- **API 30+ (Android 11):** package visibility is filtered by default; broad `QUERY_ALL_PACKAGES` requires a core-purpose justification and Play review. `MANAGE_EXTERNAL_STORAGE` is a special, restricted all-files-access permission; Storage Access Framework/system pickers should be preferred.
- **API 30+ background location:** `ACCESS_BACKGROUND_LOCATION` is granted through a separate Settings flow rather than the initial permission dialog.
- **API 33+ (Android 13):** `READ_MEDIA_IMAGES`/`READ_MEDIA_VIDEO` are not needed; the new product has no photo/file picker, upload or media collection path.
- **API 34+ (Android 14):** every foreground service needs the appropriate declared type and type-specific permission. Camera/microphone/location types also have runtime and while-in-use prerequisites; media projection requires a user-approved capture intent. The manifest's service types can be inventoried, but runtime `startForeground()` calls cannot be checked without code.
- **Google Play policy:** SMS and Call Log permission groups are restricted to qualifying default SMS/Phone/Assistant handlers. This product has no need for those permissions and will not request them.
- **32-bit ABI:** this APK contains only `armeabi-v7a`; it cannot run on Android installations that do not support 32-bit ARM apps.

Official compatibility references: [foreground-service types](https://developer.android.com/about/versions/14/changes/fgs-types-required), [background location](https://developer.android.com/develop/sensors-and-location/location/permissions/background), [package visibility](https://developer.android.com/training/package-visibility/declaring), [Play SMS/Call Log policy](https://support.google.com/googleplay/android-developer/answer/18265346), and [Play all-files/package-visibility policy](https://support.google.com/googleplay/android-developer/answer/16558241).

## REA limitations and evidence quality

- REA CLI 6.7.0 is present and its artifact inventory and per-ELF artifact inspection succeeded.
- `doctor` reports JADX and Ghidra unconfigured; Hopper is unsupported on this Windows host. `inspect-apktool-client` reports apktool unavailable, so REA Android resource decode and package/class reconstruction could not complete.
- REA safe bulk extraction was blocked by the case-insensitive ZIP path collisions. The manifest and selected XML resources were decoded with Android SDK `aapt` without executing the APK.
- No device, emulator, dynamic capture, network capture or runtime behavior was used. All capability confidence levels refer to manifest/resource evidence only.

## Full manifest component inventory

Names below are copied from the decoded manifest. The presence of a class declaration does not prove that the class body exists in this APK or that the component is reachable at runtime.

**Activities (23):**

`com.app.activity.FirstActivity`, `com.app.activity.MainActivity`, `com.app.activity.TermsActivity`, `com.app.activity.UseSafeWarningActivity`, `com.app.activity.CheckingWarningActivity`, `com.app.activity.ConfigPhoneActivity`, `com.app.activity.SettingsActivity`, `com.app.activity.SettingsFixAppActivity`, `com.app.activity.SettingsFixOppoAppActivity`, `com.app.activity.ActivityUnLockApp`, `com.app.activity.LoginActivity`, `com.app.activity.BugAllActivity`, `com.app.activity.ActivityRestriction`, `com.app.activity.ActivityMessage`, `com.app.activity.ScreenshotActivity`, `com.app.activity.ScreenActivity`, `com.app.action.AndroidTextToSpeechActivity`, `com.app.activity.liveViewving.LiveRTCPermissionMediaProjection`, `com.app.activity.liveViewving.LiveRTCTurnONScreen`, `com.app.activity.ActivityTurnONAudioRecord`, `com.app.activity.picture.ActivityTurnONTakePictureRemote`, `com.app.activity.picture.ActivityTurnONTakePicturePasswordFailed`, `com.google.android.gms.common.api.GoogleApiActivity`.

**Activity alias (1):** `com.app.activity.FirstActivityAlias`.

**Services (41):**

`com.app.service.ServiceObserver`, `com.app.service.Localization`, `com.app.service.ServiceLoc`, `com.app.service.ServiceLocDashboard`, `com.app.service.ServiceLocalization`, `com.app.service.AudioRecordService`, `com.app.activity.picture.ServiceTakePictureRemoteVersion2`, `com.app.activity.picture.ServiceTakePicturePasswordFailed`, `com.app.activity.picture.ServiceTakePictureRemoteVersion1`, `com.app.service.RecordCallService`, `com.app.service.LocLive`, `com.app.service.ClipboardService`, `com.app.service.UploadCallService`, `com.app.service.UploadDataService`, `com.app.service.GetDataRootService`, `com.app.service.UploadRecordAudioService`, `com.app.service.UploadScreenService`, `com.recorder.call.services.NService`, `com.app.service.ServiceScreenshotRoot`, `com.app.service.ServiceScreenshotRemoteRoot`, `com.app.service.UploadScreenRemoteService`, `com.app.service.ServiceScreenshotAuto`, `com.app.service.ServiceUpdateInfoDashboard`, `com.app.service.ServiceCheckSettings`, `com.app.service.LaunchActService`, `com.app.activity.liveViewving.LiveRTCVideoAudioService`, `com.app.activity.liveViewving.LiveRTCScreenService`, `com.app.service.UploadPictureRemoteService`, `com.app.service.FileExplorerRemote`, `com.app.service.UploadDataFileExplorer`, `com.app.service.ScreenRemoteService`, `com.app.service.MyFirebaseMTFMessagingService`, `com.app.service.NotificationListener`, `com.app.service.AccessService`, `com.google.firebase.messaging.FirebaseMessagingService`, `com.google.firebase.components.ComponentDiscoveryService`, `com.google.firebase.sessions.SessionLifecycleService`, `com.google.android.gms.measurement.AppMeasurementService`, `com.google.android.gms.measurement.AppMeasurementJobService`, `com.google.android.datatransport.runtime.backends.TransportBackendDiscovery`, `com.google.android.datatransport.runtime.scheduling.jobscheduling.JobInfoSchedulerService`.

**Receivers (16):**

`com.app.received.ConnectionChangeReceived`, `com.app.received.ScreenOFFReceived`, `com.app.received.SMSReceived`, `com.app.received.AppsReceived`, `com.app.received.AllReceived`, `com.app.received.StopLocLive`, `com.app.received.IMRootReceived`, `com.app.received.AppsUsageTimeAlarmReceived`, `com.app.received.LocationReceived`, `com.app.received.BootReceived`, `com.app.received.CallReceived`, `com.app.received.PolicyActivate$PolicyAdmin`, `com.google.firebase.iid.FirebaseInstanceIdReceiver`, `com.google.android.gms.measurement.AppMeasurementReceiver`, `com.google.android.datatransport.runtime.scheduling.jobscheduling.AlarmManagerSchedulerBroadcastReceiver`, `androidx.profileinstaller.ProfileInstallReceiver`.

**Providers (2):** `com.google.firebase.provider.FirebaseInitProvider`, `androidx.startup.InitializationProvider`.

**Complete `uses-permission` names (55):**

`android.permission.ACCESS_ADSERVICES_AD_ID`, `android.permission.ACCESS_ADSERVICES_ATTRIBUTION`, `android.permission.ACCESS_BACKGROUND_LOCATION`, `android.permission.ACCESS_COARSE_LOCATION`, `android.permission.ACCESS_FINE_LOCATION`, `android.permission.ACCESS_NETWORK_STATE`, `android.permission.ACCESS_SUPERUSER`, `android.permission.ACCESS_WIFI_STATE`, `android.permission.CALL_PHONE`, `android.permission.CAMERA`, `android.permission.CHANGE_NETWORK_STATE`, `android.permission.CHANGE_WIFI_STATE`, `android.permission.DISABLE_KEYGUARD`, `android.permission.FLASHLIGHT`, `android.permission.FOREGROUND_SERVICE`, `android.permission.FOREGROUND_SERVICE_CAMERA`, `android.permission.FOREGROUND_SERVICE_DATA_SYNC`, `android.permission.FOREGROUND_SERVICE_LOCATION`, `android.permission.FOREGROUND_SERVICE_MEDIA_PROJECTION`, `android.permission.FOREGROUND_SERVICE_MICROPHONE`, `android.permission.GET_ACCOUNTS`, `android.permission.INTERNET`, `android.permission.MANAGE_EXTERNAL_STORAGE`, `android.permission.MODIFY_AUDIO_SETTINGS`, `android.permission.PACKAGE_USAGE_STATS`, `android.permission.POST_NOTIFICATIONS`, `android.permission.PROCESS_OUTGOING_CALLS`, `android.permission.QUERY_ALL_PACKAGES`, `android.permission.READ_CALENDAR`, `android.permission.READ_CALL_LOG`, `android.permission.READ_CONTACTS`, `android.permission.READ_EXTERNAL_STORAGE`, `android.permission.READ_MEDIA_IMAGES`, `android.permission.READ_MEDIA_VIDEO`, `android.permission.READ_PHONE_NUMBERS`, `android.permission.READ_PHONE_STATE`, `android.permission.READ_SMS`, `android.permission.REBOOT`, `android.permission.RECEIVE_BOOT_COMPLETED`, `android.permission.RECEIVE_MMS`, `android.permission.RECEIVE_SMS`, `android.permission.RECORD_AUDIO`, `android.permission.REQUEST_DELETE_PACKAGES`, `android.permission.REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`, `android.permission.SCHEDULE_EXACT_ALARM`, `android.permission.SEND_SMS`, `android.permission.SYSTEM_ALERT_WINDOW`, `android.permission.USE_FULL_SCREEN_INTENT`, `android.permission.VIBRATE`, `android.permission.WAKE_LOCK`, `android.permission.WRITE_EXTERNAL_STORAGE`, `com.google.android.c2dm.permission.RECEIVE`, `com.google.android.finsky.permission.BIND_GET_INSTALL_REFERRER_SERVICE`, `com.google.android.gms.permission.AD_ID`, `monitor.phone062026.DYNAMIC_RECEIVER_NOT_EXPORTED_PERMISSION`.

\n

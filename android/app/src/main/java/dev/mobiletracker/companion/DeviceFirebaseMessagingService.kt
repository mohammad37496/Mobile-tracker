package dev.mobiletracker.companion

import android.content.Context
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import java.util.concurrent.Executors

/** FCM carries only a sync command; no battery, model, location or other device data is pushed. */
class DeviceFirebaseMessagingService : FirebaseMessagingService() {
    override fun onNewToken(token: String) {
        FcmPushRegistration.register(this, token)
    }

    override fun onMessageReceived(message: RemoteMessage) {
        val settings = getSharedPreferences("mobiletracker-settings", Context.MODE_PRIVATE)
        if (!DevicePrivacyNoticePolicy.canCollect(
                settings.getString("privacy_notice_version", null),
                settings.getString("privacy_notice_required_version", null),
                settings.getString("privacy_notice_server_version", null),
            ) || !DevicePushMessagePolicy.shouldSchedule(message.data["type"], message.data["requestedAt"], settings.getBoolean("global_paused", true))) return
        // JobService re-checks account pause, owner grant and device consent before reading data.
        DeviceHealthSyncScheduler.schedule(this, 0L)
    }
}

internal object DevicePushMessagePolicy {
    fun shouldSchedule(type: String?, requestedAt: String?, locallyPaused: Boolean): Boolean =
        !locallyPaused && type == "sync_now" && !requestedAt.isNullOrBlank()
}

internal object DevicePushRegistrationPolicy {
    fun allows(currentNotice: Boolean, locallyPaused: Boolean, healthReady: Boolean, notificationReady: Boolean): Boolean =
        currentNotice && !locallyPaused && (healthReady || notificationReady)
}

internal object FcmPushRegistration {
    private val io = Executors.newSingleThreadExecutor()

    fun initialize(context: Context): Boolean {
        return runCatching {
            FirebaseApp.getApps(context).any { it.name == FirebaseApp.DEFAULT_APP_NAME } ||
                FirebaseApp.initializeApp(context) != null
        }.getOrDefault(false)
    }

    fun refreshAndRegister(context: Context) {
        if (!initialize(context)) return
        runCatching { FirebaseMessaging.getInstance().token }
            .onSuccess { task -> task.addOnSuccessListener { token -> register(context, token) } }
    }

    fun register(context: Context, token: String) {
        if (!initialize(context) || token.length !in 20..4096) return
        val appContext = context.applicationContext
        io.execute {
            runCatching {
                val settings = appContext.getSharedPreferences("mobiletracker-settings", Context.MODE_PRIVATE)
                val currentNotice = DevicePrivacyNoticePolicy.canCollect(
                        settings.getString("privacy_notice_version", null),
                        settings.getString("privacy_notice_required_version", null),
                        settings.getString("privacy_notice_server_version", null),
                    )
                val locallyPaused = settings.getBoolean("global_paused", true)
                if (!currentNotice || locallyPaused) return@runCatching
                val store = DeviceCredentialStore(appContext)
                val api = DeviceApiClient(BuildConfig.API_BASE_URL)
                val session = DeviceSession(api, store)
                val credentials = session.credentials() ?: return@runCatching
                val receipt = api.readPrivacyNotice(credentials.accessToken)
                if (receipt.status != 200) return@runCatching
                val receiptJson = org.json.JSONObject(receipt.body)
                val requiredVersion = receiptJson.optString("requiredVersion")
                val acceptedVersion = receiptJson.optString("acceptedVersion")
                if (!DevicePrivacyNoticePolicy.canCollect(
                        settings.getString("privacy_notice_version", null), requiredVersion, acceptedVersion,
                    )) return@runCatching
                if (!settings.edit().putString("privacy_notice_required_version", requiredVersion)
                        .putString("privacy_notice_server_version", acceptedVersion).commit()) return@runCatching
                val capabilities = api.readCapabilities(credentials.accessToken)
                val healthReady = DeviceCapabilityTransmitGate.allows(capabilities, "device_health")
                val notificationReady = NotificationCapabilityTransmitGate.allows(
                    capabilities,
                    settings.getBoolean("notification_consent_accepted", false) &&
                        settings.getBoolean("notification_feature_enabled", false),
                    NotificationAccessState.isGranted(appContext),
                )
                if (!DevicePushRegistrationPolicy.allows(currentNotice, locallyPaused, healthReady, notificationReady)) return@runCatching
                api.registerPushToken(token, credentials.accessToken)
            }
        }
    }
}

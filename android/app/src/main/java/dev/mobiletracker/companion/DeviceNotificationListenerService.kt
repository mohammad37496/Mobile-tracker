package dev.mobiletracker.companion

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import android.content.ComponentName
import android.provider.Settings
import java.security.MessageDigest
import java.time.Instant

internal object NotificationAccessState {
    fun isGranted(context: android.content.Context): Boolean {
        val enabled = Settings.Secure.getString(context.contentResolver, "enabled_notification_listeners") ?: return false
        return enabled.split(':').any { ComponentName.unflattenFromString(it)?.packageName == context.packageName }
    }
}

class DeviceNotificationListenerService : NotificationListenerService() {
    override fun onListenerConnected() {
        super.onListenerConnected()
        DeviceHealthSyncScheduler.schedule(this, 0L)
    }

    override fun onNotificationPosted(sbn: StatusBarNotification) = record(sbn, "active")
    override fun onNotificationRemoved(sbn: StatusBarNotification) = record(sbn, "removed")

    private fun record(sbn: StatusBarNotification, status: String) {
        NotificationMetadataCaptureLock.withLock {
            val prefs = getSharedPreferences("mobiletracker-settings", MODE_PRIVATE)
            val allowed = prefs.getStringSet("notification_allowed_packages", emptySet())?.toSet().orEmpty()
            val selected = prefs.getStringSet("notification_user_allowed_packages", emptySet())?.toSet().orEmpty()
            val approved = prefs.getStringSet("notification_approved_packages", emptySet())?.toSet().orEmpty()
            val now = System.currentTimeMillis()
            val hasDeviceSession = runCatching { DeviceCredentialStore(this).hasUsableSession() }.getOrDefault(false)
            if (!hasDeviceSession) {
                runCatching { NotificationMetadataStore(this).use { it.clear() } }
                return@withLock
            }
            if (prefs.getBoolean("global_paused", true) || prefs.getBoolean("notification_account_paused", true) ||
                !NotificationMetadataPolicy.serverGateIsFresh(prefs.getLong("notification_gate_confirmed_at", 0L), now) ||
                !DevicePrivacyNoticePolicy.canCollect(
                    prefs.getString("privacy_notice_version", null),
                    prefs.getString("privacy_notice_required_version", null),
                    prefs.getString("privacy_notice_server_version", null),
                ) || !NotificationMetadataPolicy.isWithinRetention(sbn.postTime, now) ||
                !NotificationMetadataPolicy.shouldCapture(sbn.packageName, allowed,
                    prefs.getBoolean("notification_consent_accepted", false) && prefs.getBoolean("notification_feature_enabled", false),
                    NotificationAccessState.isGranted(this), selected, sbn.notification.category,
                    NotificationMetadataPolicy.isPublicNotification(sbn.notification.visibility == Notification.VISIBILITY_PUBLIC), approved,
                    deviceSessionAvailable = hasDeviceSession)) return@withLock
            // Intentionally do not access sbn.notification.extras, title, text, people, images or RemoteViews.
            val appLabel = runCatching { packageManager.getApplicationLabel(packageManager.getApplicationInfo(sbn.packageName, 0)).toString() }.getOrNull()
            val keyHash = MessageDigest.getInstance("SHA-256").digest(sbn.key.toByteArray(Charsets.UTF_8)).joinToString("") { "%02x".format(it) }
            runCatching {
                NotificationMetadataStore(this).use { store ->
                    store.enqueue(sbn.packageName, appLabel.orEmpty(), NotificationMetadataPolicy.category(sbn.notification.category),
                        Instant.ofEpochMilli(sbn.postTime).toString(), keyHash, status)
                }
                DeviceHealthSyncScheduler.schedule(this, 0L)
            }
        }
    }
}

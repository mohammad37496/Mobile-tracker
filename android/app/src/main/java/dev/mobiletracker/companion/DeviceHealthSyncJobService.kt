package dev.mobiletracker.companion

import android.app.job.JobInfo
import android.app.job.JobParameters
import android.app.job.JobService
import android.app.job.JobScheduler
import android.content.ComponentName
import android.content.Context
import java.util.concurrent.atomic.AtomicLong

internal object DeviceHealthSyncScheduler {
    private const val JOB_ID = 7314

    /** Schedules one persisted run; Android applies Doze/OEM batching, not exact timing. */
    fun schedule(context: Context, delayMillis: Long = DeviceHealthSyncPolicy.NORMAL_INTERVAL_MS) {
        val scheduler = context.getSystemService(Context.JOB_SCHEDULER_SERVICE) as? JobScheduler ?: return
        val job = JobInfo.Builder(JOB_ID, ComponentName(context, DeviceHealthSyncJobService::class.java))
            .setRequiredNetworkType(JobInfo.NETWORK_TYPE_ANY)
            .setMinimumLatency(delayMillis.coerceAtLeast(0L))
            .setPersisted(true)
            .build()
        scheduler.schedule(job)
    }

    /** UI refreshes must not overwrite an existing 30/60-minute backoff. */
    fun ensureScheduled(context: Context, intervalMinutes: Int = 15) {
        val scheduler = context.getSystemService(Context.JOB_SCHEDULER_SERVICE) as? JobScheduler ?: return
        if (scheduler.getPendingJob(JOB_ID) == null) schedule(context, DeviceHealthSyncPolicy.intervalMillis(intervalMinutes))
    }

    fun cancel(context: Context) {
        (context.getSystemService(Context.JOB_SCHEDULER_SERVICE) as? JobScheduler)?.cancel(JOB_ID)
    }
}

/** Each run re-checks both independent server grants before it reads any health value. */
class DeviceHealthSyncJobService : JobService() {
    private val lifecycle = DeviceHealthJobLifecycle()

    override fun onStartJob(params: JobParameters): Boolean {
        val runId = lifecycle.start()
        val isActive = { lifecycle.isActive(runId) }
        Thread {
            val settings = getSharedPreferences("mobiletracker-settings", Context.MODE_PRIVATE)
            val outcome = try {
                performSync(settings, isActive)
            } catch (_: Exception) {
                DeviceHealthSyncOutcome.TRANSIENT_FAILURE
            }
            if (lifecycle.finish(runId)) {
                when (outcome) {
                    DeviceHealthSyncOutcome.SUCCESS -> {
                        settings.edit().putInt(FAILURE_COUNT_KEY, 0).apply()
                        DeviceHealthSyncScheduler.schedule(this, DeviceHealthSyncPolicy.intervalMillis(settings.getInt(SYNC_INTERVAL_KEY, 15)))
                    }
                    DeviceHealthSyncOutcome.TRANSIENT_FAILURE -> {
                        val failures = DeviceHealthSyncPolicy.nextFailureCount(
                            settings.getInt(FAILURE_COUNT_KEY, 0), outcome,
                        )
                        settings.edit().putInt(FAILURE_COUNT_KEY, failures).apply()
                        DeviceHealthSyncScheduler.schedule(this, DeviceHealthSyncPolicy.delayForFailureCount(failures))
                    }
                    DeviceHealthSyncOutcome.GATE_CLOSED,
                    DeviceHealthSyncOutcome.AUTH_UNCERTAIN -> {
                        settings.edit().putInt(FAILURE_COUNT_KEY, 0).apply()
                        DeviceHealthSyncScheduler.cancel(this)
                    }
                }
                jobFinished(params, false)
            }
        }.start()
        return true
    }

    private fun performSync(
        settings: android.content.SharedPreferences,
        isActive: () -> Boolean,
    ): DeviceHealthSyncOutcome {
        if (settings.getBoolean("global_paused", true) || !isActive() || DeviceCredentialOperationLock.healthCollectionRevokedInProcess) return DeviceHealthSyncOutcome.GATE_CLOSED
        val api = runCatching { DeviceApiClient(BuildConfig.API_BASE_URL) }.getOrNull()
            ?: return DeviceHealthSyncOutcome.TRANSIENT_FAILURE
        val store = DeviceCredentialStore(this)
        val session = DeviceSession(api, store)
        if (!store.hasUsableHealthSession()) return DeviceHealthSyncOutcome.GATE_CLOSED
        val credentials = session.credentials()
        if (credentials == null) {
            return when {
                store.isRefreshUncertain() -> DeviceHealthSyncOutcome.AUTH_UNCERTAIN
                store.read() == null -> DeviceHealthSyncOutcome.GATE_CLOSED
                else -> DeviceHealthSyncOutcome.TRANSIENT_FAILURE // e.g. HTTP 429; token remains usable later.
            }
        }
        if (!isActive() || !store.hasUsableHealthSession()) return DeviceHealthSyncOutcome.GATE_CLOSED

        val privacyNotice = runCatching { api.readPrivacyNotice(credentials.accessToken) }.getOrElse {
            return DeviceHealthSyncOutcome.TRANSIENT_FAILURE
        }
        if (privacyNotice.status != 200) return if (isTransientStatus(privacyNotice.status)) {
            DeviceHealthSyncOutcome.TRANSIENT_FAILURE
        } else DeviceHealthSyncOutcome.GATE_CLOSED
        val privacyJson = runCatching { org.json.JSONObject(privacyNotice.body) }.getOrNull()
            ?: return DeviceHealthSyncOutcome.GATE_CLOSED
        val requiredNoticeVersion = privacyJson.optString("requiredVersion")
        val acceptedNoticeVersion = privacyJson.optString("acceptedVersion")
        if (requiredNoticeVersion.isBlank() || !settings.edit().putString("privacy_notice_required_version", requiredNoticeVersion).commit()) {
            return DeviceHealthSyncOutcome.GATE_CLOSED
        }
        if (!DevicePrivacyNoticePolicy.canCollect(
                settings.getString("privacy_notice_version", null), requiredNoticeVersion, acceptedNoticeVersion,
            )) return DeviceHealthSyncOutcome.GATE_CLOSED
        if (!settings.edit().putString("privacy_notice_server_version", acceptedNoticeVersion).commit()) {
            return DeviceHealthSyncOutcome.TRANSIENT_FAILURE
        }

        val profileResponse = api.deviceProfile(credentials.accessToken)
        if (!isActive() || !store.hasUsableHealthSession()) return DeviceHealthSyncOutcome.GATE_CLOSED
        if (profileResponse.status != 200) return if (isTransientStatus(profileResponse.status)) {
            DeviceHealthSyncOutcome.TRANSIENT_FAILURE
        } else DeviceHealthSyncOutcome.GATE_CLOSED
        if (org.json.JSONObject(profileResponse.body).optString("status") != "active") return DeviceHealthSyncOutcome.GATE_CLOSED

        val stateResponse = api.readCapabilities(credentials.accessToken)
        if (!isActive() || !store.hasUsableHealthSession() || settings.getBoolean("global_paused", true)) return DeviceHealthSyncOutcome.GATE_CLOSED
        if (stateResponse.status != 200) return if (isTransientStatus(stateResponse.status)) {
            DeviceHealthSyncOutcome.TRANSIENT_FAILURE
        } else DeviceHealthSyncOutcome.GATE_CLOSED
        val capabilitiesResponse = org.json.JSONObject(stateResponse.body)
        val approvedPackages = runCatching {
            val approvedArray = capabilitiesResponse.optJSONArray("approvedNotificationPackages") ?: org.json.JSONArray()
            NotificationMetadataPolicy.approvedPackageSet((0 until approvedArray.length()).map { approvedArray.getString(it) })
        }.getOrDefault(emptySet())
        val previousApprovedPackages = settings.getStringSet("notification_approved_packages", emptySet())?.toSet().orEmpty()
        if (previousApprovedPackages != approvedPackages) {
            val approvalUpdateSaved = NotificationMetadataCaptureLock.withLock {
                val saved = settings.edit().putStringSet("notification_approved_packages", approvedPackages)
                    .putStringSet("notification_user_allowed_packages", emptySet())
                    .putBoolean("notification_consent_accepted", false)
                    .putBoolean("notification_feature_enabled", false)
                    .putBoolean("notification_activation_requested", false)
                    .putBoolean("notification_consent_report_pending", false)
                    .putBoolean("notification_consent_action_enabled", false)
                    .putLong("notification_gate_confirmed_at", 0L).commit()
                if (saved) runCatching { NotificationMetadataStore(this).use { it.clear() } }
                saved
            }
            if (!approvalUpdateSaved) return DeviceHealthSyncOutcome.TRANSIENT_FAILURE
        }
        val accountIsPaused = !capabilitiesResponse.has("accountPaused") || capabilitiesResponse.optBoolean("accountPaused", true)
        settings.edit().putInt(SYNC_INTERVAL_KEY, DeviceHealthSyncPolicy.normalizeInterval(capabilitiesResponse.optInt("syncIntervalMinutes", 15))).apply()
        if (accountIsPaused) {
            NotificationMetadataCaptureLock.withLock {
                settings.edit().putBoolean("notification_account_paused", true).putLong("notification_gate_confirmed_at", 0L).apply()
                runCatching { NotificationMetadataStore(this).use { it.clear() } }
            }
            return DeviceHealthSyncOutcome.GATE_CLOSED
        }
        settings.edit().putBoolean("notification_account_paused", false).apply()
        val notificationResult = syncNotificationMetadata(api, credentials.accessToken, settings, isActive)
        if (!isActive() || settings.getBoolean("global_paused", true)) return DeviceHealthSyncOutcome.GATE_CLOSED
        val state = runCatching {
            val items = capabilitiesResponse.getJSONArray("items")
            (0 until items.length()).map { items.getJSONObject(it) }
                .firstOrNull { it.optString("capability") == "device_health" }
        }.getOrNull() ?: return notificationResult.asOutcome()
        val allowed = DeviceHealthSyncPolicy.canTransmit(
            settings.getBoolean("global_paused", true), state.optBoolean("ownerGrantEnabled", false),
            state.optBoolean("enabled", false), state.optString("state"), state.optString("osPermissionState"),
            accountPaused = false,
        )
        val localHealthConsent = settings.getBoolean("device_health_local_consent_enabled", false) &&
            !settings.getBoolean("device_health_consent_report_pending", false)
        if (!allowed || !localHealthConsent || !isActive()) return notificationResult.asOutcome()
        val finalCapabilityResponse = runCatching { api.readCapabilities(credentials.accessToken) }.getOrElse {
            return DeviceHealthSyncOutcome.TRANSIENT_FAILURE
        }
        val finalGateAllows = DeviceCapabilityTransmitGate.allows(finalCapabilityResponse, "device_health")
        when (DeviceHealthSyncPolicy.finalCapabilityOutcome(finalCapabilityResponse.status, finalGateAllows)) {
            DeviceHealthSyncOutcome.SUCCESS -> Unit
            DeviceHealthSyncOutcome.TRANSIENT_FAILURE -> return DeviceHealthSyncOutcome.TRANSIENT_FAILURE
            else -> return notificationResult.asOutcome()
        }
        if (!isActive() || !store.hasUsableHealthSession() || settings.getBoolean("global_paused", true) ||
            !settings.getBoolean("device_health_local_consent_enabled", false) ||
            settings.getBoolean("device_health_consent_report_pending", false)) return DeviceHealthSyncOutcome.GATE_CLOSED

        val health = DeviceHealthReader.read(this)
        if (!isActive() || !store.hasUsableHealthSession() || settings.getBoolean("global_paused", true) ||
            !settings.getBoolean("device_health_local_consent_enabled", false) ||
            settings.getBoolean("device_health_consent_report_pending", false)) return DeviceHealthSyncOutcome.GATE_CLOSED
        val sequence = settings.getLong("heartbeat_sequence", 0L) + 1L
        if (!settings.edit().putLong("heartbeat_sequence", sequence).commit()) return DeviceHealthSyncOutcome.TRANSIENT_FAILURE
        if (!isActive() || !store.hasUsableHealthSession() || settings.getBoolean("global_paused", true) ||
            !settings.getBoolean("device_health_local_consent_enabled", false) ||
            settings.getBoolean("device_health_consent_report_pending", false)) return DeviceHealthSyncOutcome.GATE_CLOSED
        val heartbeat = api.heartbeat(credentials.accessToken, sequence, health.batteryPercent, health.charging, DeviceInfoReader.read(this))
        return when {
            heartbeat.status == 202 && isActive() && store.hasUsableHealthSession() -> {
                settings.edit()
                    .putString("last_sync_at", java.time.Instant.now().toString())
                    .putString(SYNC_REQUEST_HANDLED_KEY, capabilitiesResponse.optString("syncRequestedAt").takeIf { it.isNotBlank() && it != "null" } ?: "")
                    .apply()
                if (notificationResult.active && notificationResult.outcome == DeviceHealthSyncOutcome.TRANSIENT_FAILURE) {
                    DeviceHealthSyncOutcome.TRANSIENT_FAILURE
                } else DeviceHealthSyncOutcome.SUCCESS
            }
            isTransientStatus(heartbeat.status) -> DeviceHealthSyncOutcome.TRANSIENT_FAILURE
            else -> DeviceHealthSyncOutcome.GATE_CLOSED
        }
    }

    private fun syncNotificationMetadata(
        api: DeviceApiClient,
        accessToken: String,
        settings: android.content.SharedPreferences,
        isActive: () -> Boolean,
    ): NotificationSyncResult {
        val locallyEnabled = settings.getBoolean("notification_feature_enabled", false) &&
            settings.getBoolean("notification_consent_accepted", false)
        if (!locallyEnabled || !NotificationAccessState.isGranted(this)) {
            NotificationMetadataCaptureLock.withLock { runCatching { NotificationMetadataStore(this).use { it.clear() } } }
            return NotificationSyncResult(false, DeviceHealthSyncOutcome.GATE_CLOSED)
        }
        val gate = runCatching { api.readCapabilities(accessToken) }.getOrElse {
            return NotificationSyncResult(true, DeviceHealthSyncOutcome.TRANSIENT_FAILURE)
        }
        if (!isActive() || settings.getBoolean("global_paused", true)) return NotificationSyncResult(false, DeviceHealthSyncOutcome.GATE_CLOSED)
        if (gate.status == 429 || gate.status in 500..599) return NotificationSyncResult(true, DeviceHealthSyncOutcome.TRANSIENT_FAILURE)
        if (!NotificationCapabilityTransmitGate.allows(gate, locallyEnabled, NotificationAccessState.isGranted(this))) {
            clearNotificationGate(settings, if (gate.status == 403) "owner_or_device_grant_disabled" else "permission_or_consent_unavailable")
            return NotificationSyncResult(false, DeviceHealthSyncOutcome.GATE_CLOSED)
        }
        settings.edit().putLong("notification_gate_confirmed_at", System.currentTimeMillis()).apply()
        val allowlist = runCatching { api.notificationApps(accessToken) }.getOrElse {
            return NotificationSyncResult(true, DeviceHealthSyncOutcome.TRANSIENT_FAILURE)
        }
        if (allowlist.status != 200) {
            if (allowlist.status == 429 || allowlist.status in 500..599) return NotificationSyncResult(true, DeviceHealthSyncOutcome.TRANSIENT_FAILURE)
            clearNotificationGate(settings, "owner_allowlist_unavailable")
            return NotificationSyncResult(false, DeviceHealthSyncOutcome.GATE_CLOSED)
        }
        val packages = runCatching {
            val array = org.json.JSONObject(allowlist.body).optJSONArray("packages") ?: org.json.JSONArray()
            (0 until array.length()).map { array.getString(it) }.toSet()
        }.getOrDefault(emptySet())
        val finalGate = runCatching { api.readCapabilities(accessToken) }.getOrElse {
            return NotificationSyncResult(true, DeviceHealthSyncOutcome.TRANSIENT_FAILURE)
        }
        if (finalGate.status == 429 || finalGate.status in 500..599) return NotificationSyncResult(true, DeviceHealthSyncOutcome.TRANSIENT_FAILURE)
        if (!NotificationCapabilityTransmitGate.allows(finalGate, locallyEnabled, NotificationAccessState.isGranted(this))) {
            clearNotificationGate(settings, "server_gate_closed")
            return NotificationSyncResult(false, DeviceHealthSyncOutcome.GATE_CLOSED)
        }
        val finalAllowlist = runCatching { api.notificationApps(accessToken) }.getOrElse {
            return NotificationSyncResult(true, DeviceHealthSyncOutcome.TRANSIENT_FAILURE)
        }
        if (finalAllowlist.status != 200) {
            if (finalAllowlist.status == 429 || finalAllowlist.status in 500..599) return NotificationSyncResult(true, DeviceHealthSyncOutcome.TRANSIENT_FAILURE)
            clearNotificationGate(settings, "owner_allowlist_unavailable")
            return NotificationSyncResult(false, DeviceHealthSyncOutcome.GATE_CLOSED)
        }
        val finalPackages = runCatching {
            val array = org.json.JSONObject(finalAllowlist.body).optJSONArray("packages") ?: org.json.JSONArray()
            (0 until array.length()).map { array.getString(it) }.toSet()
        }.getOrDefault(emptySet())
        val sendResult: Pair<org.json.JSONArray?, ApiResponse?>? = try {
            NotificationMetadataCaptureLock.withLock {
                val now = System.currentTimeMillis()
                val localConsent = settings.getBoolean("notification_consent_accepted", false) &&
                    settings.getBoolean("notification_feature_enabled", false)
                val noticeCurrent = DevicePrivacyNoticePolicy.canCollect(
                    settings.getString("privacy_notice_version", null),
                    settings.getString("privacy_notice_required_version", null),
                    settings.getString("privacy_notice_server_version", null),
                )
                if (!isActive() || settings.getBoolean("global_paused", true) ||
                    settings.getBoolean("notification_account_paused", true) || !localConsent ||
                    !runCatching { DeviceCredentialStore(this).hasUsableSession() }.getOrDefault(false) ||
                    !NotificationAccessState.isGranted(this) || !noticeCurrent ||
                    !NotificationCapabilityTransmitGate.allows(finalGate, localConsent, NotificationAccessState.isGranted(this))) {
                    return@withLock null
                }
                settings.edit().putStringSet("notification_allowed_packages", finalPackages)
                    .putLong("notification_gate_confirmed_at", now).apply()
                val selected = settings.getStringSet("notification_user_allowed_packages", emptySet())?.toSet().orEmpty()
                val permitted = selected.intersect(finalPackages)
                val batch = NotificationMetadataStore(this).use { store ->
                    store.discardNotAllowed(permitted)
                    store.pending(100)
                }
                if (batch.length() == 0) return@withLock Pair(null, null)
                Pair(batch, api.notificationMetadata(accessToken, batch))
            }
        } catch (_: Exception) {
            return NotificationSyncResult(true, DeviceHealthSyncOutcome.TRANSIENT_FAILURE)
        }
        if (sendResult == null) {
            clearNotificationGate(settings, "local_gate_closed")
            return NotificationSyncResult(false, DeviceHealthSyncOutcome.GATE_CLOSED)
        }
        val finalBatch = sendResult.first ?: return NotificationSyncResult(true, DeviceHealthSyncOutcome.SUCCESS)
        val sent = sendResult.second ?: return NotificationSyncResult(true, DeviceHealthSyncOutcome.TRANSIENT_FAILURE)
        return when {
            sent.status == 202 -> {
                runCatching { NotificationMetadataStore(this).use { it.acknowledge(finalBatch) } }
                settings.edit().putString("last_notification_sync_at", java.time.Instant.now().toString()).putString("last_notification_error_code", "").apply()
                NotificationSyncResult(true, DeviceHealthSyncOutcome.SUCCESS)
            }
            sent.status == 429 || sent.status in 500..599 -> {
                settings.edit().putString("last_notification_error_code", "temporary_server_error").apply()
                NotificationSyncResult(true, DeviceHealthSyncOutcome.TRANSIENT_FAILURE)
            }
            sent.status == 403 -> {
                clearNotificationGate(settings, "server_gate_closed")
                NotificationSyncResult(false, DeviceHealthSyncOutcome.GATE_CLOSED)
            }
            else -> {
                settings.edit().putString("last_notification_error_code", "sync_rejected").apply()
                NotificationSyncResult(true, DeviceHealthSyncOutcome.TRANSIENT_FAILURE)
            }
        }
    }

    private fun clearNotificationGate(settings: android.content.SharedPreferences, errorCode: String) {
        NotificationMetadataCaptureLock.withLock {
            settings.edit().putLong("notification_gate_confirmed_at", 0L)
                .putString("last_notification_error_code", errorCode).apply()
            runCatching { NotificationMetadataStore(this).use { it.clear() } }
        }
    }

    private data class NotificationSyncResult(val active: Boolean, val outcome: DeviceHealthSyncOutcome) {
        fun asOutcome(): DeviceHealthSyncOutcome = if (active) outcome else DeviceHealthSyncOutcome.GATE_CLOSED
    }

    private fun isTransientStatus(status: Int) = status == 429 || status in 500..599

    override fun onStopJob(params: JobParameters): Boolean {
        lifecycle.stop()
        return true
    }

    private companion object {
        const val FAILURE_COUNT_KEY = "heartbeat_transient_failure_count"
        const val SYNC_INTERVAL_KEY = "sync_interval_minutes"
        const val SYNC_REQUEST_HANDLED_KEY = "sync_request_handled_at"
    }
}

internal enum class DeviceHealthSyncOutcome { SUCCESS, TRANSIENT_FAILURE, GATE_CLOSED, AUTH_UNCERTAIN }

/** Pure bounded cadence policy: 15m normal, then 30m and 60m on consecutive transient failures. */
internal object DeviceHealthSyncPolicy {
    const val NORMAL_INTERVAL_MS = 15 * 60 * 1000L
    const val FIRST_BACKOFF_MS = 30 * 60 * 1000L
    const val MAX_BACKOFF_MS = 60 * 60 * 1000L

    fun normalizeInterval(minutes: Int): Int = if (minutes == 15 || minutes == 30 || minutes == 60) minutes else 15
    fun intervalMillis(minutes: Int): Long = normalizeInterval(minutes) * 60 * 1000L

    fun delayForFailureCount(failureCount: Int): Long = when {
        failureCount <= 0 -> NORMAL_INTERVAL_MS
        failureCount == 1 -> FIRST_BACKOFF_MS
        else -> MAX_BACKOFF_MS
    }

    fun nextFailureCount(current: Int, outcome: DeviceHealthSyncOutcome): Int = when (outcome) {
        DeviceHealthSyncOutcome.SUCCESS, DeviceHealthSyncOutcome.GATE_CLOSED, DeviceHealthSyncOutcome.AUTH_UNCERTAIN -> 0
        DeviceHealthSyncOutcome.TRANSIENT_FAILURE -> (current + 1).coerceAtMost(2)
    }

    fun canSchedule(outcome: DeviceHealthSyncOutcome): Boolean =
        outcome == DeviceHealthSyncOutcome.SUCCESS || outcome == DeviceHealthSyncOutcome.TRANSIENT_FAILURE

    /** Distinguishes temporary inability to re-check consent from a definitive closed gate. */
    fun finalCapabilityOutcome(httpStatus: Int, gateAllows: Boolean): DeviceHealthSyncOutcome = when {
        httpStatus == 429 || httpStatus in 500..599 -> DeviceHealthSyncOutcome.TRANSIENT_FAILURE
        gateAllows -> DeviceHealthSyncOutcome.SUCCESS
        else -> DeviceHealthSyncOutcome.GATE_CLOSED
    }

    fun canTransmit(
        paused: Boolean,
        ownerGrant: Boolean,
        deviceConsent: Boolean,
        state: String,
        osPermissionState: String,
        deviceActive: Boolean = true,
        accountPaused: Boolean = false,
    ): Boolean = !paused && !accountPaused && deviceActive && ownerGrant && deviceConsent && state == "enabled" && osPermissionState == "not_required"
}

/** A failed UI refresh must not discard an existing retry/backoff unless credentials are unusable. */
internal object DeviceHealthRefreshFailurePolicy {
    fun shouldCancelScheduledSync(hasCredentials: Boolean, refreshUncertain: Boolean): Boolean =
        !hasCredentials || refreshUncertain
}

/** Invalidates stale worker threads when Android stops or restarts a scheduled job. */
internal class DeviceHealthJobLifecycle {
    private val generation = AtomicLong(0L)

    fun start(): Long = generation.incrementAndGet()
    fun stop() { generation.incrementAndGet() }
    fun isActive(runId: Long): Boolean = generation.get() == runId
    fun finish(runId: Long): Boolean = generation.compareAndSet(runId, runId + 1L)
}

package dev.mobiletracker.companion

/** Privacy boundary for notification collection: never reads Notification.extras or RemoteViews. */
internal object NotificationMetadataPolicy {
    // Notification collection requires a fresh server approval; stale package approval expires quickly.
    const val SERVER_GATE_MAX_AGE_MS = 20 * 60 * 1000L
    const val MAX_SELECTED_PACKAGES = 20
    const val MAX_PENDING_AGE_MS = 30L * 24 * 60 * 60 * 1000

    private val packageNamePattern = Regex("[A-Za-z_][A-Za-z0-9_]*(?:\\.[A-Za-z_][A-Za-z0-9_]*)+")
    private val privatePackageSegments = setOf(
        "sms", "mms", "message", "messages", "messaging", "chat", "chats", "messenger", "whatsapp", "telegram",
        "signal", "discord", "slack", "teams", "wechat", "viber", "line", "kakao", "snapchat", "instagram", "facebook",
        "gmail", "gm", "mail", "outlook", "authenticator", "authy", "duo", "okta", "bank", "banking", "wallet",
        "finance", "health", "medical", "patient", "fitbit", "shealth", "mychart", "authenticator2",
    )

    /** Matches the backend's package-segment grammar for manually entered allowlist candidates. */
    fun isValidPackageName(value: String, approvedPackages: Set<String> = emptySet()): Boolean =
        value.length <= 255 && packageNamePattern.matches(value) &&
            value.split('.').none { it.lowercase() in privatePackageSegments } && value in approvedPackages

    fun approvedPackageSet(values: Collection<String>): Set<String> =
        values.filter { isValidPackageName(it, setOf(it)) }.toSet()

    fun isPublicNotification(isPublic: Boolean): Boolean = isPublic

    fun isWithinRetention(postedAtMillis: Long, nowMillis: Long): Boolean =
        postedAtMillis >= nowMillis - MAX_PENDING_AGE_MS && postedAtMillis <= nowMillis + 5 * 60 * 1000L

    fun serverGateIsFresh(confirmedAtMillis: Long, nowMillis: Long): Boolean =
        confirmedAtMillis > 0L && nowMillis >= confirmedAtMillis && nowMillis - confirmedAtMillis <= SERVER_GATE_MAX_AGE_MS

    fun shouldCapture(
        packageName: String?,
        ownerAllowedPackages: Set<String>,
        consentAccepted: Boolean,
        accessGranted: Boolean,
        userSelectedPackages: Set<String> = ownerAllowedPackages,
        notificationCategory: String? = null,
        publicNotification: Boolean = true,
        approvedPackages: Set<String> = emptySet(),
        deviceSessionAvailable: Boolean = false,
    ): Boolean = consentAccepted && accessGranted && publicNotification &&
        deviceSessionAvailable &&
        notificationCategory in setOf("sys", "promo", "progress", "status", "service") &&
        !packageName.isNullOrBlank() && isValidPackageName(packageName, approvedPackages) &&
        packageName in ownerAllowedPackages && packageName in userSelectedPackages

    fun category(value: String?): String = when (value) {
        "msg", "email" -> "message"
        "social" -> "social"
        "sys", "service", "progress", "status" -> "system"
        "promo" -> "promotion"
        null, "" -> "unknown"
        else -> "other"
    }

    fun safeAppLabel(value: String?): String = value.orEmpty()
        .filterNot { it.isISOControl() }
        .trim()
        .take(80)
        .ifBlank { "برنامه ناشناس" }
}

internal data class NotificationConsentFlags(
    val consentAccepted: Boolean,
    val featureEnabled: Boolean,
    val activationRequested: Boolean,
)

internal object NotificationConsentPolicy {
    /** Explicit withdrawal revokes local consent as well as activation, requiring fresh consent next time. */
    fun afterExplicitWithdrawal() = NotificationConsentFlags(
        consentAccepted = false,
        featureEnabled = false,
        activationRequested = false,
    )

    /** A rotated disclosure invalidates the old local receipt and requires a fresh user action. */
    fun afterConsentVersionExpiry() = afterExplicitWithdrawal()
}

internal object NotificationConsentReportPolicy {
    fun allows(enabled: Boolean, accountPaused: Boolean, ownerGrantEnabled: Boolean, acceptedVersion: String?, requiredVersion: String): Boolean =
        !enabled || (!accountPaused && ownerGrantEnabled && acceptedVersion == requiredVersion)
}

/** Serializes listener writes with pause, revoke and local outbox cleanup. */
internal object NotificationMetadataCaptureLock {
    private val lock = Any()
    fun <T> withLock(block: () -> T): T = synchronized(lock) { block() }

    /** Queue UI-originated mutations so an in-flight network send never blocks the main thread. */
    fun executeAsync(executor: java.util.concurrent.Executor, block: () -> Unit) {
        executor.execute { withLock(block) }
    }
}

internal object NotificationCapabilityTransmitGate {
    fun canTransmit(httpStatus: Int, accountPaused: Boolean?, ownerGrant: Boolean?, deviceConsent: Boolean?, consentVersion: String?, acceptedConsentVersion: String?, state: String?, permission: String?, localConsent: Boolean, accessGranted: Boolean): Boolean =
        httpStatus == 200 && accountPaused == false && ownerGrant == true && deviceConsent == true &&
            DeviceConsentVersionPolicy.isCurrent(consentVersion, acceptedConsentVersion) &&
            state == "enabled" && permission == "granted" && localConsent && accessGranted

    fun allows(response: ApiResponse, localConsent: Boolean, accessGranted: Boolean): Boolean = runCatching {
        val root = org.json.JSONObject(response.body)
        val items = root.optJSONArray("items") ?: return@runCatching false
        val state = (0 until items.length()).map { items.getJSONObject(it) }
            .firstOrNull { it.optString("capability") == "selected_notification_metadata" }
            ?: return@runCatching false
        canTransmit(response.status, if (root.has("accountPaused")) root.optBoolean("accountPaused") else null,
            state.optBoolean("ownerGrantEnabled"), state.optBoolean("deviceConsentEnabled"),
            state.optString("consentVersion").takeIf { it.isNotBlank() && it != "null" },
            state.optString("acceptedConsentVersion").takeIf { it.isNotBlank() && it != "null" },
            state.optString("state"), state.optString("osPermissionState"), localConsent, accessGranted)
    }.getOrDefault(false)
}

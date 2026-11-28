package dev.mobiletracker.companion

/** Privacy boundary for notification collection: never reads Notification.extras or RemoteViews. */
internal object NotificationMetadataPolicy {
    // The longest owner-configurable sync interval is 60 minutes; keep a 15-minute jitter window.
    const val SERVER_GATE_MAX_AGE_MS = 75 * 60 * 1000L
    const val MAX_SELECTED_PACKAGES = 20
    const val MAX_PENDING_AGE_MS = 30L * 24 * 60 * 60 * 1000

    private val packageNamePattern = Regex("[A-Za-z_][A-Za-z0-9_]*(?:\\.[A-Za-z_][A-Za-z0-9_]*)+")

    /** Matches the backend's package-segment grammar for manually entered allowlist candidates. */
    fun isValidPackageName(value: String): Boolean =
        value.length <= 255 && packageNamePattern.matches(value)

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
    ): Boolean = consentAccepted && accessGranted && !packageName.isNullOrBlank() &&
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
}

/** Serializes listener writes with pause, revoke and local outbox cleanup. */
internal object NotificationMetadataCaptureLock {
    private val lock = Any()
    fun <T> withLock(block: () -> T): T = synchronized(lock) { block() }
}

internal object NotificationCapabilityTransmitGate {
    fun canTransmit(httpStatus: Int, accountPaused: Boolean?, ownerGrant: Boolean?, deviceConsent: Boolean?, state: String?, permission: String?, localConsent: Boolean, accessGranted: Boolean): Boolean =
        httpStatus == 200 && accountPaused == false && ownerGrant == true && deviceConsent == true &&
            state == "enabled" && permission == "granted" && localConsent && accessGranted

    fun allows(response: ApiResponse, localConsent: Boolean, accessGranted: Boolean): Boolean = runCatching {
        val root = org.json.JSONObject(response.body)
        val items = root.optJSONArray("items") ?: return@runCatching false
        val state = (0 until items.length()).map { items.getJSONObject(it) }
            .firstOrNull { it.optString("capability") == "selected_notification_metadata" }
            ?: return@runCatching false
        canTransmit(response.status, if (root.has("accountPaused")) root.optBoolean("accountPaused") else null,
            state.optBoolean("ownerGrantEnabled"), state.optBoolean("deviceConsentEnabled"), state.optString("state"),
            state.optString("osPermissionState"), localConsent, accessGranted)
    }.getOrDefault(false)
}

package dev.mobiletracker.companion

/** Device-consent writes use the receipt state version, never the independent owner-grant version. */
internal object DeviceConsentStateVersionPolicy {
    fun expectedVersion(stateVersion: Long): Long? = stateVersion.takeIf { it >= 0L }
}

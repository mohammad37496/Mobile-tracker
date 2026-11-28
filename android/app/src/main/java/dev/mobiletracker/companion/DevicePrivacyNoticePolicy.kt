package dev.mobiletracker.companion

/** Bump only when the pre-login privacy disclosure materially changes. */
internal object DevicePrivacyNoticePolicy {
    const val VERSION = "privacy-notice-v2"

    fun supports(requiredVersion: String?): Boolean = requiredVersion == VERSION

    fun canCollect(localVersion: String?, serverRequiredVersion: String?, serverAcceptedVersion: String?): Boolean =
        supports(serverRequiredVersion) && !localVersion.isNullOrBlank() && localVersion == serverRequiredVersion && serverAcceptedVersion == serverRequiredVersion
}

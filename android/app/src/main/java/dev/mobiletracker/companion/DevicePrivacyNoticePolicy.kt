package dev.mobiletracker.companion

/** Bump only when the pre-login privacy disclosure materially changes. */
internal object DevicePrivacyNoticePolicy {
    const val VERSION = "privacy-notice-v3"

    fun supports(requiredVersion: String?): Boolean = requiredVersion == VERSION

    fun hasRequiredDisclosureDetails(controllerName: String?, privacyContact: String?, dataProcessor: String?, dataRegion: String?, backupRetention: String?, auditRetention: String?): Boolean =
        listOf(controllerName, privacyContact, dataProcessor, dataRegion, backupRetention, auditRetention).all { !it.isNullOrBlank() }

    fun shouldVerifyOnResume(verifiedThisSession: Boolean, localVersion: String?): Boolean =
        !verifiedThisSession || localVersion != VERSION

    fun canCollect(localVersion: String?, serverRequiredVersion: String?, serverAcceptedVersion: String?): Boolean =
        supports(serverRequiredVersion) && !localVersion.isNullOrBlank() && localVersion == serverRequiredVersion && serverAcceptedVersion == serverRequiredVersion
}

package dev.mobiletracker.companion

/** Accepts only a usable server-provided consent version and preserves it byte-for-byte. */
internal object DeviceConsentVersionPolicy {
    fun acceptedVersion(value: String?): String? = value?.takeIf {
        it.isNotBlank() && it.length <= MAX_LENGTH
    }

    fun isCurrent(consentVersion: String?, acceptedConsentVersion: String?): Boolean =
        acceptedVersion(consentVersion) != null && acceptedVersion(acceptedConsentVersion) != null &&
            consentVersion == acceptedConsentVersion

    private const val MAX_LENGTH = 32
}

/** Health consent is effective only while both its receipt version and privacy notice remain current. */
internal object DeviceHealthConsentStatePolicy {
    fun isCurrent(consentVersion: String?, acceptedConsentVersion: String?, privacyNoticeCurrent: Boolean): Boolean =
        privacyNoticeCurrent && DeviceConsentVersionPolicy.isCurrent(consentVersion, acceptedConsentVersion)
}

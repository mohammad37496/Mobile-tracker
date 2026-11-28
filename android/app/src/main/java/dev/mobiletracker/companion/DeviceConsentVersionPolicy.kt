package dev.mobiletracker.companion

/** Accepts only a usable server-provided consent version and preserves it byte-for-byte. */
internal object DeviceConsentVersionPolicy {
    fun acceptedVersion(value: String?): String? = value?.takeIf {
        it.isNotBlank() && it.length <= MAX_LENGTH
    }

    private const val MAX_LENGTH = 32
}

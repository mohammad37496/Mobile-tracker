package dev.mobiletracker.companion

/** Pure, bounded projection of the five device metadata fields permitted by device-health consent. */
internal data class DeviceInfoMetadata(
    val manufacturer: String,
    val model: String,
    val androidVersion: String,
    val androidSdk: Int,
    val appVersion: String,
) {
    fun asMap(): Map<String, Any> = linkedMapOf(
        "manufacturer" to manufacturer,
        "model" to model,
        "androidVersion" to androidVersion,
        "androidSdk" to androidSdk,
        "appVersion" to appVersion,
    )
}

internal object DeviceInfoMapping {
    fun create(
        manufacturer: String?,
        model: String?,
        androidVersion: String?,
        androidSdk: Int,
        appVersion: String?,
    ): DeviceInfoMetadata = DeviceInfoMetadata(
        manufacturer = bounded(manufacturer, 80),
        model = bounded(model, 80),
        androidVersion = bounded(androidVersion, 40),
        androidSdk = androidSdk.coerceAtLeast(1),
        appVersion = bounded(appVersion, 40),
    )

    private fun bounded(value: String?, maxLength: Int): String =
        value?.takeIf { it.isNotBlank() }?.take(maxLength) ?: "unknown"
}

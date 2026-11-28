package dev.mobiletracker.companion

import org.json.JSONObject

/** Parses a fresh server capability response immediately before a data POST. */
internal object DeviceCapabilityTransmitGate {
    private val supportedCapabilities = setOf("device_health", "selected_notification_metadata")

    fun isSupportedCapability(capability: String): Boolean = capability in supportedCapabilities

    fun canTransmit(
        httpStatus: Int,
        accountPaused: Boolean?,
        capabilityFound: Boolean,
        ownerGrantEnabled: Boolean?,
        deviceConsentEnabled: Boolean?,
        consentVersion: String?,
        acceptedConsentVersion: String?,
        enabled: Boolean?,
        state: String?,
        osPermissionState: String?,
        expectedOsPermissionState: String = "not_required",
    ): Boolean = httpStatus == 200 && accountPaused == false && capabilityFound &&
        ownerGrantEnabled == true && deviceConsentEnabled == true && enabled == true &&
        DeviceConsentVersionPolicy.isCurrent(consentVersion, acceptedConsentVersion) &&
        state == "enabled" && osPermissionState == expectedOsPermissionState

    fun allows(response: ApiResponse, capability: String, expectedOsPermissionState: String = "not_required"): Boolean =
        if (!isSupportedCapability(capability)) false else runCatching {
        val root = JSONObject(response.body)
        val items = root.optJSONArray("items") ?: return@runCatching false
        var state: JSONObject? = null
        for (index in 0 until items.length()) {
            val item = items.optJSONObject(index) ?: return@runCatching false
            if (item.optString("capability") == capability) {
                state = item
                break
            }
        }
        val capabilityState = state
        canTransmit(
            httpStatus = response.status,
            accountPaused = if (root.has("accountPaused")) root.optBoolean("accountPaused") else null,
            capabilityFound = capabilityState != null,
            ownerGrantEnabled = capabilityState?.takeIf { it.has("ownerGrantEnabled") }?.optBoolean("ownerGrantEnabled"),
            deviceConsentEnabled = capabilityState?.takeIf { it.has("deviceConsentEnabled") }?.optBoolean("deviceConsentEnabled"),
            consentVersion = capabilityState?.optString("consentVersion")?.takeIf { it.isNotBlank() && it != "null" },
            acceptedConsentVersion = capabilityState?.optString("acceptedConsentVersion")?.takeIf { it.isNotBlank() && it != "null" },
            enabled = capabilityState?.takeIf { it.has("enabled") }?.optBoolean("enabled"),
            state = capabilityState?.optString("state"),
            osPermissionState = capabilityState?.optString("osPermissionState"),
            expectedOsPermissionState = expectedOsPermissionState,
        )
    }.getOrDefault(false)
}

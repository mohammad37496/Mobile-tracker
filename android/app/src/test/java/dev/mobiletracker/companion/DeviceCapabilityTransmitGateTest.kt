package dev.mobiletracker.companion

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DeviceCapabilityTransmitGateTest {
    private fun allowed(
        httpStatus: Int = 200,
        accountPaused: Boolean? = false,
        capabilityFound: Boolean = true,
        ownerGrantEnabled: Boolean? = true,
        deviceConsentEnabled: Boolean? = true,
        consentVersion: String? = "device-consent-v1",
        acceptedConsentVersion: String? = "device-consent-v1",
        enabled: Boolean? = true,
        state: String? = "enabled",
        permission: String? = "not_required",
    ) = DeviceCapabilityTransmitGate.canTransmit(
        httpStatus, accountPaused, capabilityFound, ownerGrantEnabled,
        deviceConsentEnabled, consentVersion, acceptedConsentVersion, enabled, state, permission,
    )

    @Test fun permitsOnlyFreshFullyEnabledCapabilityState() {
        assertTrue(allowed())
    }

    @Test fun pausedOrMissingAccountPauseStatePreventsTransmit() {
        assertFalse(allowed(accountPaused = true))
        assertFalse(allowed(accountPaused = null))
    }

    @Test fun unavailableOrMissingCapabilityStatePreventsTransmit() {
        assertFalse(allowed(httpStatus = 503))
        assertFalse(allowed(httpStatus = 401))
        assertFalse(allowed(capabilityFound = false))
    }

    @Test fun revokedConsentOrOwnerGrantAndNonAllowedStatePreventTransmit() {
        assertFalse(allowed(ownerGrantEnabled = false))
        assertFalse(allowed(ownerGrantEnabled = null))
        assertFalse(allowed(deviceConsentEnabled = false))
        assertFalse(allowed(deviceConsentEnabled = null))
        assertFalse(allowed(consentVersion = "device-consent-v0", acceptedConsentVersion = "device-consent-v1"))
        assertFalse(allowed(consentVersion = null))
        assertFalse(allowed(acceptedConsentVersion = null))
        assertFalse(allowed(enabled = false))
        assertFalse(allowed(enabled = null))
        assertFalse(allowed(state = "disabled"))
        assertFalse(allowed(state = null))
        assertFalse(allowed(permission = "unknown"))
    }

    @Test fun onlyCurrentProductCapabilitiesCanUseTheGenericTransmitGate() {
        assertTrue(DeviceCapabilityTransmitGate.isSupportedCapability("device_health"))
        assertTrue(DeviceCapabilityTransmitGate.isSupportedCapability("selected_notification_metadata"))
        assertFalse(DeviceCapabilityTransmitGate.isSupportedCapability("location"))
        assertFalse(DeviceCapabilityTransmitGate.isSupportedCapability("installed_app_inventory"))
        assertFalse(DeviceCapabilityTransmitGate.isSupportedCapability("user_selected_files"))
    }

}

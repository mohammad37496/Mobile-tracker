package dev.mobiletracker.companion

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DeviceConsentStateVersionPolicyTest {
    @Test
    fun usesTheConsentReceiptStateVersionRatherThanOwnerGrantVersion() {
        val consentReceiptStateVersion = 3L
        assertEquals(consentReceiptStateVersion, DeviceConsentStateVersionPolicy.expectedVersion(consentReceiptStateVersion))
    }

    @Test
    fun missingOrNegativeConsentStateVersionFailsClosed() {
        assertNull(DeviceConsentStateVersionPolicy.expectedVersion(-1L))
    }

    @Test
    fun acceptsTheVersionValueExposedByTheDeviceCapabilitiesContract() {
        assertEquals(3L, DeviceConsentStateVersionPolicy.expectedVersion(3L))
        assertNull(DeviceConsentStateVersionPolicy.expectedVersion(-1L))
    }

    @Test
    fun healthConsentRequiresMatchingReceiptVersionAndCurrentPrivacyNotice() {
        assertTrue(DeviceHealthConsentStatePolicy.isCurrent("device-consent-v3", "device-consent-v3", true))
        assertFalse(DeviceHealthConsentStatePolicy.isCurrent("device-consent-v2", "device-consent-v3", true))
        assertFalse(DeviceHealthConsentStatePolicy.isCurrent("device-consent-v3", "device-consent-v3", false))
        assertFalse(DeviceHealthConsentStatePolicy.isCurrent(null, "device-consent-v3", true))
    }
}

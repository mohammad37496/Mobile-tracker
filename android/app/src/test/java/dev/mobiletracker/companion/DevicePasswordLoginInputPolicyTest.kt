package dev.mobiletracker.companion

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DevicePasswordLoginInputPolicyTest {
    @Test
    fun acceptsCredentialLengthsWithinTheDeviceLoginContract() {
        assertTrue(DevicePasswordLoginInputPolicy.isValid("o", "p".repeat(12)))
        assertTrue(DevicePasswordLoginInputPolicy.isValid("u".repeat(80), "p".repeat(1024)))
    }

    @Test
    fun rejectsBlankOrOutOfRangeCredentialsBeforeNetworkLogin() {
        assertFalse(DevicePasswordLoginInputPolicy.isValid("", "p".repeat(12)))
        assertFalse(DevicePasswordLoginInputPolicy.isValid(" ", "p".repeat(12)))
        assertFalse(DevicePasswordLoginInputPolicy.isValid("u".repeat(81), "p".repeat(12)))
        assertFalse(DevicePasswordLoginInputPolicy.isValid("owner", "p".repeat(11)))
        assertFalse(DevicePasswordLoginInputPolicy.isValid("owner", "p".repeat(1025)))
    }
}

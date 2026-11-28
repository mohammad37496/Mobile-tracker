package dev.mobiletracker.companion

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.assertEquals
import org.junit.Test

class DevicePrivacyNoticePolicyTest {
    @Test fun appBuildContainsTheCurrentNoticeVersionAndFailsClosedOnNewerServerVersion() {
        assertEquals("privacy-notice-v2", DevicePrivacyNoticePolicy.VERSION)
        assertTrue(DevicePrivacyNoticePolicy.supports("privacy-notice-v2"))
        assertFalse(DevicePrivacyNoticePolicy.supports("privacy-notice-v3"))
    }

    @Test fun publicVersionDiscoveryNeverSubstitutesForAnAuthenticatedReceipt() {
        assertTrue(DevicePrivacyNoticePolicy.canCollect("privacy-notice-v2", "privacy-notice-v2", "privacy-notice-v2"))
        assertFalse(DevicePrivacyNoticePolicy.canCollect("privacy-notice-v2", "privacy-notice-v2", null))
        assertFalse(DevicePrivacyNoticePolicy.canCollect("privacy-notice-v2", "privacy-notice-v2", ""))
    }

    @Test fun collectionRequiresMatchingLocalAndServerNoticeVersions() {
        assertTrue(DevicePrivacyNoticePolicy.canCollect("privacy-notice-v2", "privacy-notice-v2", "privacy-notice-v2"))
        assertFalse(DevicePrivacyNoticePolicy.canCollect(null, "privacy-notice-v2", "privacy-notice-v2"))
        assertFalse(DevicePrivacyNoticePolicy.canCollect("privacy-notice-v0", "privacy-notice-v2", "privacy-notice-v2"))
        assertFalse(DevicePrivacyNoticePolicy.canCollect("privacy-notice-v2", "privacy-notice-v2", null))
        assertFalse(DevicePrivacyNoticePolicy.canCollect("privacy-notice-v2", "privacy-notice-v2", "privacy-notice-v0"))
    }
}

package dev.mobiletracker.companion

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.assertEquals
import org.junit.Test

class DevicePrivacyNoticePolicyTest {
    @Test fun appBuildContainsTheCurrentNoticeVersionAndFailsClosedOnNewerServerVersion() {
        assertEquals("privacy-notice-v3", DevicePrivacyNoticePolicy.VERSION)
        assertTrue(DevicePrivacyNoticePolicy.supports("privacy-notice-v3"))
        assertFalse(DevicePrivacyNoticePolicy.supports("privacy-notice-v2"))
    }

    @Test fun returningToAnAlreadyVerifiedLoginScreenDoesNotReLockCredentialFields() {
        assertFalse(DevicePrivacyNoticePolicy.shouldVerifyOnResume(true, "privacy-notice-v3"))
        assertTrue(DevicePrivacyNoticePolicy.shouldVerifyOnResume(false, "privacy-notice-v3"))
        assertTrue(DevicePrivacyNoticePolicy.shouldVerifyOnResume(true, null))
        assertTrue(DevicePrivacyNoticePolicy.shouldVerifyOnResume(true, "privacy-notice-v1"))
    }

    @Test fun publicVersionDiscoveryNeverSubstitutesForAnAuthenticatedReceipt() {
        assertTrue(DevicePrivacyNoticePolicy.canCollect("privacy-notice-v3", "privacy-notice-v3", "privacy-notice-v3"))
        assertFalse(DevicePrivacyNoticePolicy.canCollect("privacy-notice-v3", "privacy-notice-v3", null))
        assertFalse(DevicePrivacyNoticePolicy.canCollect("privacy-notice-v3", "privacy-notice-v3", ""))
    }

    @Test fun collectionRequiresMatchingLocalAndServerNoticeVersions() {
        assertTrue(DevicePrivacyNoticePolicy.canCollect("privacy-notice-v3", "privacy-notice-v3", "privacy-notice-v3"))
        assertFalse(DevicePrivacyNoticePolicy.canCollect(null, "privacy-notice-v3", "privacy-notice-v3"))
        assertFalse(DevicePrivacyNoticePolicy.canCollect("privacy-notice-v0", "privacy-notice-v3", "privacy-notice-v3"))
        assertFalse(DevicePrivacyNoticePolicy.canCollect("privacy-notice-v3", "privacy-notice-v3", null))
        assertFalse(DevicePrivacyNoticePolicy.canCollect("privacy-notice-v3", "privacy-notice-v3", "privacy-notice-v0"))
    }

    @Test fun organizationIdentityAndContactMustBeConfiguredBeforeConsentCanBeAccepted() {
        assertTrue(DevicePrivacyNoticePolicy.hasRequiredDisclosureDetails("Employer", "privacy contact", "Processor", "Region", "Backup retention", "Audit retention"))
        assertFalse(DevicePrivacyNoticePolicy.hasRequiredDisclosureDetails(null, "privacy contact", "Processor", "Region", "Backup retention", "Audit retention"))
        assertFalse(DevicePrivacyNoticePolicy.hasRequiredDisclosureDetails("Employer", "", "Processor", "Region", "Backup retention", "Audit retention"))
    }
}

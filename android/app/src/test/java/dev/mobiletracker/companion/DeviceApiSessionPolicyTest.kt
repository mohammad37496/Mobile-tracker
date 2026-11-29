package dev.mobiletracker.companion

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class DeviceApiSessionPolicyTest {
    private val now = Instant.parse("2026-11-28T12:00:00Z")
    private val valid = DeviceCredentials(
        "123e4567-e89b-42d3-a456-426614174000",
        "a".repeat(48), now.plusSeconds(60).toString(),
        "b".repeat(48), now.plusSeconds(3600).toString(),
    )

    @Test fun validSessionCanBeUsed() {
        assertTrue(DeviceCredentialValidation.isValid(valid, now))
        assertTrue(DeviceCredentialValidation.isRefreshable(valid, now))
    }

    @Test fun expiredAccessTokenCanStillBeRotated() {
        val expiredAccess = valid.copy(accessExpiresAt = now.minusSeconds(1).toString())
        assertFalse(DeviceCredentialValidation.isValid(expiredAccess, now))
        assertTrue(DeviceCredentialValidation.isRefreshable(expiredAccess, now))
    }

    @Test fun malformedOrExpiredRefreshExpiryFailsClosed() {
        assertFalse(DeviceCredentialValidation.isRefreshable(valid.copy(accessExpiresAt = "not-a-date"), now))
        assertFalse(DeviceCredentialValidation.isRefreshable(valid.copy(refreshExpiresAt = "not-a-date"), now))
        assertFalse(DeviceCredentialValidation.isRefreshable(valid.copy(refreshExpiresAt = now.minusSeconds(1).toString()), now))
    }

    @Test fun refreshExpiryMustFollowAccessExpiry() {
        assertFalse(DeviceCredentialValidation.isRefreshable(valid.copy(refreshExpiresAt = now.plusSeconds(30).toString()), now))
    }

    @Test fun notificationCollectionRequiresARefreshableSessionAndNoRevocationLatch() {
        assertTrue(DeviceCredentialValidation.canUseForCollection(valid, false, false, now))
        assertFalse(DeviceCredentialValidation.canUseForCollection(valid, true, false, now))
        assertFalse(DeviceCredentialValidation.canUseForCollection(valid, false, true, now))
        assertFalse(DeviceCredentialValidation.canUseForCollection(null, false, false, now))
        assertFalse(DeviceCredentialValidation.canUseForCollection(
            valid.copy(refreshExpiresAt = now.minusSeconds(1).toString()), false, false, now,
        ))
    }

    @Test fun credentialPersistenceDoesNotUndoExplicitNotificationRevocation() {
        DeviceCredentialOperationLock.notificationCollectionRevokedInProcess = false
        DeviceCredentialOperationLock.healthCollectionRevokedInProcess = false
        DeviceCredentialOperationLock.onNotificationCollectionRevocationStarted()
        assertTrue(DeviceCredentialOperationLock.notificationCollectionRevokedInProcess)
        assertFalse(DeviceCredentialOperationLock.healthCollectionRevokedInProcess)
        DeviceCredentialOperationLock.onHealthCollectionRevocationStarted()
        assertTrue(DeviceCredentialOperationLock.healthCollectionRevokedInProcess)
        val healthConsentRequest = DeviceCredentialOperationLock.beginHealthConsentRequest {}
        DeviceCredentialOperationLock.refreshUncertainInProcess = true
        DeviceCredentialOperationLock.onCredentialsPersisted()
        assertTrue(DeviceCredentialOperationLock.notificationCollectionRevokedInProcess)
        assertTrue(DeviceCredentialOperationLock.healthCollectionRevokedInProcess)
        assertFalse(DeviceCredentialOperationLock.refreshUncertainInProcess)
        DeviceCredentialOperationLock.onExplicitNotificationConsentPersisted()
        assertFalse(DeviceCredentialOperationLock.notificationCollectionRevokedInProcess)
        assertTrue(DeviceCredentialOperationLock.healthCollectionRevokedInProcess)
        DeviceCredentialOperationLock.onExplicitHealthConsentPersisted(healthConsentRequest)
        assertFalse(DeviceCredentialOperationLock.healthCollectionRevokedInProcess)
    }

    @Test fun aNewEnrollmentRequiresFreshConsentForBothCollectionCapabilities() {
        DeviceCredentialOperationLock.notificationCollectionRevokedInProcess = false
        DeviceCredentialOperationLock.healthCollectionRevokedInProcess = false
        DeviceCredentialOperationLock.onNewEnrollmentStarted()
        assertTrue(DeviceCredentialOperationLock.notificationCollectionRevokedInProcess)
        assertTrue(DeviceCredentialOperationLock.healthCollectionRevokedInProcess)
        DeviceCredentialOperationLock.onExplicitNotificationConsentPersisted()
        val staleHealthConsentRequest = DeviceCredentialOperationLock.beginHealthConsentRequest {}
        DeviceCredentialOperationLock.onNewEnrollmentStarted()
        DeviceCredentialOperationLock.onExplicitHealthConsentPersisted(staleHealthConsentRequest)
        assertTrue(DeviceCredentialOperationLock.healthCollectionRevokedInProcess)
    }

    @Test fun rateLimitedRefreshPreservesUnconsumedCredentials() {
        assertFalse(DeviceRefreshPolicy.shouldClearCredentials(429))
    }

    @Test fun onlyDefinitiveInvalidOrReplayStatusesClearCredentials() {
        listOf(401, 409).forEach { status ->
            assertTrue("HTTP $status is definitive", DeviceRefreshPolicy.shouldClearCredentials(status))
        }
        listOf(403, 429, 500, 502, 503).forEach { status ->
            assertFalse("HTTP $status must preserve credentials", DeviceRefreshPolicy.shouldClearCredentials(status))
        }
    }

    @Test fun unlinkClearsLocalCredentialsOnlyAfterNoContent() {
        assertTrue(DeviceUnlinkPolicy.shouldClearLocalCredentials(204))
        listOf(200, 401, 403, 404, 429, 500).forEach { status ->
            assertFalse("HTTP $status must preserve local credentials", DeviceUnlinkPolicy.shouldClearLocalCredentials(status))
        }
    }

    @Test fun heartbeatRequiresBothIndependentGrantsAndNoPause() {
        assertTrue(DeviceHealthSyncPolicy.canTransmit(false, true, true, "enabled", "not_required"))
        assertFalse(DeviceHealthSyncPolicy.canTransmit(false, false, true, "enabled", "not_required"))
        assertFalse(DeviceHealthSyncPolicy.canTransmit(false, true, false, "enabled", "not_required"))
        assertFalse(DeviceHealthSyncPolicy.canTransmit(true, true, true, "enabled", "not_required"))
        assertFalse(DeviceHealthSyncPolicy.canTransmit(false, true, true, "paused", "not_required"))
        assertFalse(DeviceHealthSyncPolicy.canTransmit(false, true, true, "enabled", "unknown"))
        assertFalse(DeviceHealthSyncPolicy.canTransmit(false, true, true, "enabled", "not_required", deviceActive = false))
        assertFalse(DeviceHealthSyncPolicy.canTransmit(false, true, true, "enabled", "not_required", accountPaused = true))
    }
}

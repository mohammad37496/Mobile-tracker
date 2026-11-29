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

    @Test
    fun staleEnableResponseCannotUndoNewerHealthConsentRevocation() {
        val requests = DeviceConsentRequestGeneration()
        var localConsent = false
        var collectionBlocked = true
        val enableRequest = requests.begin { collectionBlocked = true }
        val revokeRequest = requests.begin {
            collectionBlocked = true
            localConsent = false
        }

        val staleEnableWrite = requests.ifCurrent(enableRequest) {
            localConsent = true
            collectionBlocked = false
            true
        }
        assertNull(staleEnableWrite)
        assertFalse(localConsent)
        assertTrue(collectionBlocked)

        val revokeWrite = requests.ifCurrent(revokeRequest) {
            localConsent = false
            collectionBlocked = true
            true
        }
        assertEquals(true, revokeWrite)
        assertFalse(localConsent)
        assertTrue(collectionBlocked)
    }

    @Test
    fun completedEnableIsStillFollowedByNewerRevocation() {
        val requests = DeviceConsentRequestGeneration()
        var localConsent = false
        var collectionBlocked = true
        val enableRequest = requests.begin { collectionBlocked = true }

        val enableWrite = requests.ifCurrent(enableRequest) {
            localConsent = true
            collectionBlocked = false
            true
        }
        assertEquals(true, enableWrite)
        assertTrue(localConsent)
        assertFalse(collectionBlocked)

        val revokeRequest = requests.begin {
            localConsent = false
            collectionBlocked = true
        }
        assertTrue(requests.isCurrent(revokeRequest))
        assertFalse(localConsent)
        assertTrue(collectionBlocked)
    }

    @Test
    fun credentialClearInvalidatesAnyInFlightHealthEnableResponse() {
        DeviceCredentialOperationLock.healthCollectionRevokedInProcess = false
        val enableRequest = DeviceCredentialOperationLock.beginHealthConsentRequest {}
        DeviceCredentialOperationLock.onCollectionRevocationStarted()

        var staleResponseApplied = false
        val result = DeviceCredentialOperationLock.ifCurrentHealthConsentRequest(enableRequest) {
            staleResponseApplied = true
            DeviceCredentialOperationLock.onExplicitHealthConsentPersisted(enableRequest)
        }

        assertNull(result)
        assertFalse(staleResponseApplied)
        assertTrue(DeviceCredentialOperationLock.healthCollectionRevokedInProcess)
        DeviceCredentialOperationLock.healthCollectionRevokedInProcess = false
    }

    @Test
    fun invalidatedResponseReleasesOnlyItsOwnInFlightUiState() {
        val requests = DeviceConsentRequestGeneration()
        val flight = DeviceConsentReportFlight()
        val oldRequest = requests.begin()
        flight.start(oldRequest)
        assertTrue(flight.isInFlight())
        requests.begin() // fail-closed / credential clear invalidates the pending response
        assertNull(requests.ifCurrent(oldRequest) { "stale response must not persist consent" })
        assertTrue(flight.finishIfActive(oldRequest))
        assertFalse(flight.isInFlight())

        val supersededRequest = requests.begin()
        flight.start(supersededRequest)
        val currentRequest = requests.begin()
        flight.start(currentRequest)
        assertNull(requests.ifCurrent(supersededRequest) { "superseded response must not persist consent" })
        assertFalse(flight.finishIfActive(supersededRequest))
        assertTrue(flight.isInFlight())
        assertTrue(flight.finishIfActive(currentRequest))
        assertFalse(flight.isInFlight())
    }
}

package dev.mobiletracker.companion

import org.junit.Assert.assertFalse
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class DeviceHealthJobLifecycleTest {
    @Test
    fun stoppingInvalidatesTheCurrentRunAndPreventsItFromFinishingANewerRun() {
        val lifecycle = DeviceHealthJobLifecycle()
        val firstRun = lifecycle.start()
        assertTrue(lifecycle.isActive(firstRun))

        lifecycle.stop()
        assertFalse(lifecycle.isActive(firstRun))

        val secondRun = lifecycle.start()
        assertTrue(lifecycle.isActive(secondRun))
        assertFalse(lifecycle.finish(firstRun))
        assertTrue(lifecycle.isActive(secondRun))
        assertTrue(lifecycle.finish(secondRun))
        assertFalse(lifecycle.isActive(secondRun))
        assertFalse(lifecycle.finish(secondRun))
    }

    @Test
    fun heartbeatCadenceUsesNormalIntervalAndBoundedBackoff() {
        assertEquals(15 * 60 * 1000L, DeviceHealthSyncPolicy.delayForFailureCount(0))
        assertEquals(30 * 60 * 1000L, DeviceHealthSyncPolicy.delayForFailureCount(1))
        assertEquals(60 * 60 * 1000L, DeviceHealthSyncPolicy.delayForFailureCount(2))
        assertEquals(60 * 60 * 1000L, DeviceHealthSyncPolicy.delayForFailureCount(99))
    }

    @Test
    fun cadenceResetsAfterSuccessAndStopsWhenAuthorizationGateCloses() {
        assertEquals(0, DeviceHealthSyncPolicy.nextFailureCount(2, DeviceHealthSyncOutcome.SUCCESS))
        assertEquals(0, DeviceHealthSyncPolicy.nextFailureCount(2, DeviceHealthSyncOutcome.GATE_CLOSED))
        assertEquals(0, DeviceHealthSyncPolicy.nextFailureCount(2, DeviceHealthSyncOutcome.AUTH_UNCERTAIN))
        assertEquals(1, DeviceHealthSyncPolicy.nextFailureCount(0, DeviceHealthSyncOutcome.TRANSIENT_FAILURE))
        assertEquals(2, DeviceHealthSyncPolicy.nextFailureCount(1, DeviceHealthSyncOutcome.TRANSIENT_FAILURE))
        assertTrue(DeviceHealthSyncPolicy.canSchedule(DeviceHealthSyncOutcome.SUCCESS))
        assertTrue(DeviceHealthSyncPolicy.canSchedule(DeviceHealthSyncOutcome.TRANSIENT_FAILURE))
        assertFalse(DeviceHealthSyncPolicy.canSchedule(DeviceHealthSyncOutcome.GATE_CLOSED))
        assertFalse(DeviceHealthSyncPolicy.canSchedule(DeviceHealthSyncOutcome.AUTH_UNCERTAIN))
    }

    @Test
    fun finalCapabilityRecheckTreatsTransientHttpStatusesAsRetryable() {
        listOf(429, 500, 502, 503).forEach { status ->
            assertEquals(
                "HTTP $status",
                DeviceHealthSyncOutcome.TRANSIENT_FAILURE,
                DeviceHealthSyncPolicy.finalCapabilityOutcome(status, gateAllows = false),
            )
        }
    }

    @Test
    fun finalCapabilityRecheckOnlyAcceptsFreshFullyEnabledState() {
        assertEquals(DeviceHealthSyncOutcome.SUCCESS, DeviceHealthSyncPolicy.finalCapabilityOutcome(200, gateAllows = true))
        assertEquals(DeviceHealthSyncOutcome.GATE_CLOSED, DeviceHealthSyncPolicy.finalCapabilityOutcome(200, gateAllows = false))
        assertEquals(DeviceHealthSyncOutcome.GATE_CLOSED, DeviceHealthSyncPolicy.finalCapabilityOutcome(401, gateAllows = false))
    }

    @Test
    fun failedMainActivityRefreshPreservesJobOnlyWhileCredentialsRemainUsable() {
        assertFalse(DeviceHealthRefreshFailurePolicy.shouldCancelScheduledSync(hasCredentials = true, refreshUncertain = false))
        assertTrue(DeviceHealthRefreshFailurePolicy.shouldCancelScheduledSync(hasCredentials = false, refreshUncertain = false))
        assertTrue(DeviceHealthRefreshFailurePolicy.shouldCancelScheduledSync(hasCredentials = true, refreshUncertain = true))
        assertTrue(DeviceHealthRefreshFailurePolicy.shouldCancelScheduledSync(hasCredentials = false, refreshUncertain = true))
    }

    @Test
    fun acceptedConsentVersionRequiresNonBlankValueOfAtMost32Characters() {
        assertEquals("server-consent-v7", DeviceConsentVersionPolicy.acceptedVersion("server-consent-v7"))
        assertEquals("x".repeat(32), DeviceConsentVersionPolicy.acceptedVersion("x".repeat(32)))
        assertEquals(null, DeviceConsentVersionPolicy.acceptedVersion(null))
        assertEquals(null, DeviceConsentVersionPolicy.acceptedVersion(""))
        assertEquals(null, DeviceConsentVersionPolicy.acceptedVersion(" \t\n"))
        assertEquals(null, DeviceConsentVersionPolicy.acceptedVersion("x".repeat(33)))
    }

    @Test
    fun acceptedConsentVersionPreservesExactServerValue() {
        val serverValue = " consent-v2 "
        assertEquals(serverValue, DeviceConsentVersionPolicy.acceptedVersion(serverValue))
    }

    @Test
    fun expiredOrUnverifiableConsentVersionIsNeverCurrent() {
        assertTrue(DeviceConsentVersionPolicy.isCurrent("device-consent-v2", "device-consent-v2"))
        assertFalse(DeviceConsentVersionPolicy.isCurrent("device-consent-v1", "device-consent-v2"))
        assertFalse(DeviceConsentVersionPolicy.isCurrent(null, "device-consent-v2"))
        assertFalse(DeviceConsentVersionPolicy.isCurrent("device-consent-v2", null))
        assertFalse(DeviceConsentVersionPolicy.isCurrent("x".repeat(33), "x".repeat(33)))
    }
}

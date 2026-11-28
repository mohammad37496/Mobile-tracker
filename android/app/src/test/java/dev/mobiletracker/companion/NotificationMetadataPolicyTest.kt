package dev.mobiletracker.companion

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit

class NotificationMetadataPolicyTest {
    @Test fun captureRequiresExplicitConsentAccessAndAllowlistedPackage() {
        val allowed = setOf("com.example.chat")
        assertTrue(NotificationMetadataPolicy.shouldCapture("com.example.chat", allowed, true, true))
        assertFalse(NotificationMetadataPolicy.shouldCapture("com.example.chat", allowed, false, true))
        assertFalse(NotificationMetadataPolicy.shouldCapture("com.example.chat", allowed, true, false))
        assertFalse(NotificationMetadataPolicy.shouldCapture("com.example.other", allowed, true, true))
        assertTrue(NotificationMetadataPolicy.shouldCapture("com.example.chat", allowed, true, true, setOf("com.example.chat")))
        assertFalse(NotificationMetadataPolicy.shouldCapture("com.example.chat", allowed, true, true, emptySet()))
        assertFalse(NotificationMetadataPolicy.shouldCapture("com.example.chat", allowed, true, true, setOf("com.example.other")))
    }

    @Test fun categoryAndLabelAreBoundedMetadataOnly() {
        assertEquals("message", NotificationMetadataPolicy.category("msg"))
        assertEquals("social", NotificationMetadataPolicy.category("social"))
        assertEquals("unknown", NotificationMetadataPolicy.category(null))
        assertEquals("Chat", NotificationMetadataPolicy.safeAppLabel("  Chat\n"))
        assertEquals("برنامه ناشناس", NotificationMetadataPolicy.safeAppLabel("\n"))
    }

    @Test fun notificationCaptureRequiresARecentServerGateConfirmation() {
        val now = 10_000_000L
        assertTrue(NotificationMetadataPolicy.serverGateIsFresh(now, now))
        assertTrue(NotificationMetadataPolicy.serverGateIsFresh(now - NotificationMetadataPolicy.SERVER_GATE_MAX_AGE_MS, now))
        assertFalse(NotificationMetadataPolicy.serverGateIsFresh(0L, now))
        assertFalse(NotificationMetadataPolicy.serverGateIsFresh(now - NotificationMetadataPolicy.SERVER_GATE_MAX_AGE_MS - 1L, now))
        assertFalse(NotificationMetadataPolicy.serverGateIsFresh(now + 1L, now))
    }

    @Test fun localNotificationOutboxHonorsThirtyDayRetentionAndPackageLimit() {
        val now = 100L * 24 * 60 * 60 * 1000
        assertTrue(NotificationMetadataPolicy.isWithinRetention(now - NotificationMetadataPolicy.MAX_PENDING_AGE_MS, now))
        assertFalse(NotificationMetadataPolicy.isWithinRetention(now - NotificationMetadataPolicy.MAX_PENDING_AGE_MS - 1, now))
        assertTrue(NotificationMetadataPolicy.isWithinRetention(now + 5 * 60 * 1000L, now))
        assertFalse(NotificationMetadataPolicy.isWithinRetention(now + 5 * 60 * 1000L + 1, now))
        assertEquals(20, NotificationMetadataPolicy.MAX_SELECTED_PACKAGES)
    }

    @Test fun manualPackageNamesMatchBackendSegmentGrammar() {
        assertTrue(NotificationMetadataPolicy.isValidPackageName("com.example.messaging"))
        assertTrue(NotificationMetadataPolicy.isValidPackageName("org.example_app.Client2"))
        assertFalse(NotificationMetadataPolicy.isValidPackageName("2com.example"))
        assertFalse(NotificationMetadataPolicy.isValidPackageName("com.2example"))
        assertFalse(NotificationMetadataPolicy.isValidPackageName("com.example."))
        assertFalse(NotificationMetadataPolicy.isValidPackageName("com.example-foo"))
        assertFalse(NotificationMetadataPolicy.isValidPackageName("a".repeat(256)))
    }

    @Test fun explicitNotificationConsentWithdrawalRequiresFreshConsent() {
        val withdrawn = NotificationConsentPolicy.afterExplicitWithdrawal()
        assertFalse(withdrawn.consentAccepted)
        assertFalse(withdrawn.featureEnabled)
        assertFalse(withdrawn.activationRequested)
    }

    @Test fun notificationTransmitRequiresBothServerAndOsGates() {
        assertTrue(NotificationCapabilityTransmitGate.canTransmit(200, false, true, true, "enabled", "granted", true, true))
        assertFalse(NotificationCapabilityTransmitGate.canTransmit(200, true, true, true, "enabled", "granted", true, true))
        assertFalse(NotificationCapabilityTransmitGate.canTransmit(200, false, false, true, "enabled", "granted", true, true))
        assertFalse(NotificationCapabilityTransmitGate.canTransmit(200, false, true, true, "enabled", "denied", true, true))
        assertFalse(NotificationCapabilityTransmitGate.canTransmit(200, false, true, true, "enabled", "granted", false, true))
    }

    @Test fun pauseAndRevokeWaitForAnInFlightSendToFinishItsSerializedSection() {
        val sendEntered = CountDownLatch(1)
        val pauseAttempted = CountDownLatch(1)
        val releaseSend = CountDownLatch(1)
        val order = Collections.synchronizedList(mutableListOf<String>())
        val send = Thread {
            NotificationMetadataCaptureLock.withLock {
                order.add("send-start")
                sendEntered.countDown()
                check(releaseSend.await(2, TimeUnit.SECONDS))
                order.add("send-finish")
            }
        }
        val pause = Thread {
            check(sendEntered.await(2, TimeUnit.SECONDS))
            pauseAttempted.countDown()
            NotificationMetadataCaptureLock.withLock { order.add("pause-clear") }
        }
        send.start()
        pause.start()
        assertTrue(pauseAttempted.await(2, TimeUnit.SECONDS))
        releaseSend.countDown()
        send.join(2000)
        pause.join(2000)
        assertFalse(send.isAlive)
        assertFalse(pause.isAlive)
        assertEquals(listOf("send-start", "send-finish", "pause-clear"), order.toList())
    }
}

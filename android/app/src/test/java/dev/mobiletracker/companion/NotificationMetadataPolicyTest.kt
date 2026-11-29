package dev.mobiletracker.companion

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.util.Collections
import java.util.concurrent.CountDownLatch
import java.util.concurrent.Executors
import java.util.concurrent.TimeUnit

class NotificationMetadataPolicyTest {
    @Test fun captureRequiresExplicitConsentAccessAndAllowlistedPackage() {
        val allowed = setOf("com.example.workportal")
        val approved = setOf("com.example.workportal")
        assertTrue(NotificationMetadataPolicy.shouldCapture("com.example.workportal", allowed, true, true, approved, "sys", true, approved, deviceSessionAvailable = true))
        assertFalse(NotificationMetadataPolicy.shouldCapture("com.example.workportal", allowed, false, true, approved, "sys", true, approved, deviceSessionAvailable = true))
        assertFalse(NotificationMetadataPolicy.shouldCapture("com.example.workportal", allowed, true, false, approved, "sys", true, approved, deviceSessionAvailable = true))
        assertFalse(NotificationMetadataPolicy.shouldCapture("com.example.other", allowed, true, true, approved, "sys", true, approved, deviceSessionAvailable = true))
        assertFalse(NotificationMetadataPolicy.shouldCapture("com.example.workportal", allowed, true, true, emptySet(), "sys", true, approved, deviceSessionAvailable = true))
        assertFalse(NotificationMetadataPolicy.shouldCapture("com.example.workportal", allowed, true, true, approved, null, true, approved, deviceSessionAvailable = true))
        assertFalse(NotificationMetadataPolicy.shouldCapture("com.example.workportal", allowed, true, true, approved, "message", true, approved, deviceSessionAvailable = true))
        assertFalse(NotificationMetadataPolicy.shouldCapture("com.example.workportal", allowed, true, true, approved, "sys", false, approved, deviceSessionAvailable = true))
        assertFalse(NotificationMetadataPolicy.shouldCapture("com.example.workportal", allowed, true, true, approved, "sys", true, approved, deviceSessionAvailable = false))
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
        assertTrue(NotificationMetadataPolicy.isValidPackageName("com.example.workportal", setOf("com.example.workportal")))
        assertFalse(NotificationMetadataPolicy.isValidPackageName("com.example.messaging", setOf("com.example.messaging")))
        assertFalse(NotificationMetadataPolicy.isValidPackageName("com.example.workportal"))
        assertFalse(NotificationMetadataPolicy.isValidPackageName("2com.example"))
        assertFalse(NotificationMetadataPolicy.isValidPackageName("com.2example"))
        assertFalse(NotificationMetadataPolicy.isValidPackageName("com.example."))
        assertFalse(NotificationMetadataPolicy.isValidPackageName("com.example-foo"))
        assertFalse(NotificationMetadataPolicy.isValidPackageName("a".repeat(256)))
    }

    @Test fun approvedPackageSetRejectsUnknownAndPrivatePackageIds() {
        assertEquals(setOf("com.example.workportal"), NotificationMetadataPolicy.approvedPackageSet(
            listOf("com.example.workportal", "com.whatsapp", "com.google.android.apps.authenticator2", "invalid", "com.example.workportal"),
        ))
        assertTrue(NotificationMetadataPolicy.approvedPackageSet(emptyList()).isEmpty())
    }

    @Test fun explicitNotificationConsentWithdrawalRequiresFreshConsent() {
        val withdrawn = NotificationConsentPolicy.afterExplicitWithdrawal()
        assertFalse(withdrawn.consentAccepted)
        assertFalse(withdrawn.featureEnabled)
        assertFalse(withdrawn.activationRequested)
    }

    @Test fun notificationConsentWithdrawalRemainsAvailableDuringPauseAndDisclosureRotation() {
        assertTrue(NotificationConsentReportPolicy.allows(false, true, false, "notification-metadata-v2", "notification-metadata-v2"))
        assertTrue(NotificationConsentReportPolicy.allows(false, false, false, "notification-metadata-v0", "notification-metadata-v2"))
        assertFalse(NotificationConsentReportPolicy.allows(true, true, true, "notification-metadata-v2", "notification-metadata-v2"))
        assertFalse(NotificationConsentReportPolicy.allows(true, false, false, "notification-metadata-v2", "notification-metadata-v2"))
        assertFalse(NotificationConsentReportPolicy.allows(true, false, true, "notification-metadata-v0", "notification-metadata-v2"))
    }

    @Test fun expiredNotificationConsentAlsoRequiresFreshUserAction() {
        val expired = NotificationConsentPolicy.afterConsentVersionExpiry()
        assertFalse(expired.consentAccepted)
        assertFalse(expired.featureEnabled)
        assertFalse(expired.activationRequested)
    }

    @Test fun notificationTransmitRequiresBothServerAndOsGates() {
        assertTrue(NotificationCapabilityTransmitGate.canTransmit(200, false, true, true, "notification-metadata-v2", "notification-metadata-v2", "enabled", "granted", true, true))
        assertFalse(NotificationCapabilityTransmitGate.canTransmit(200, true, true, true, "notification-metadata-v2", "notification-metadata-v2", "enabled", "granted", true, true))
        assertFalse(NotificationCapabilityTransmitGate.canTransmit(200, false, false, true, "notification-metadata-v2", "notification-metadata-v2", "enabled", "granted", true, true))
        assertFalse(NotificationCapabilityTransmitGate.canTransmit(200, false, true, true, "notification-metadata-v2", "notification-metadata-v2", "enabled", "denied", true, true))
        assertFalse(NotificationCapabilityTransmitGate.canTransmit(200, false, true, true, "notification-metadata-v2", "notification-metadata-v2", "enabled", "granted", false, true))
        assertFalse(NotificationCapabilityTransmitGate.canTransmit(200, false, true, true, "notification-metadata-v1", "notification-metadata-v2", "enabled", "granted", true, true))
        assertFalse(NotificationCapabilityTransmitGate.canTransmit(200, false, true, true, "notification-metadata-v0", "notification-metadata-v2", "enabled", "granted", true, true))
        assertFalse(NotificationCapabilityTransmitGate.canTransmit(200, false, true, true, null, "notification-metadata-v2", "enabled", "granted", true, true))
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

    @Test fun asyncOutboxMutationReturnsImmediatelyAndRunsAfterInFlightSend() {
        val sendEntered = CountDownLatch(1)
        val releaseSend = CountDownLatch(1)
        val cleanupFinished = CountDownLatch(1)
        val dispatchReturned = CountDownLatch(1)
        val order = Collections.synchronizedList(mutableListOf<String>())
        val executor = Executors.newSingleThreadExecutor()
        val send = Thread {
            NotificationMetadataCaptureLock.withLock {
                order.add("send-start")
                sendEntered.countDown()
                check(releaseSend.await(3, TimeUnit.SECONDS))
                order.add("send-finish")
            }
        }
        send.start()
        assertTrue("send did not acquire the capture lock", sendEntered.await(2, TimeUnit.SECONDS))
        val caller = Thread {
            NotificationMetadataCaptureLock.executeAsync(executor) {
                order.add("revoke-cleanup")
                cleanupFinished.countDown()
            }
            dispatchReturned.countDown()
        }
        try {
            caller.start()
            assertTrue("UI-originated dispatch must not wait for the in-flight send", dispatchReturned.await(250, TimeUnit.MILLISECONDS))
            assertFalse("cleanup must remain serialized behind the in-flight send", cleanupFinished.await(100, TimeUnit.MILLISECONDS))
            releaseSend.countDown()
            assertTrue("background cleanup did not run after send completion", cleanupFinished.await(2, TimeUnit.SECONDS))
        } finally {
            releaseSend.countDown()
            executor.shutdownNow()
            send.join(2_000)
            caller.join(2_000)
        }
        assertFalse("send thread did not finish", send.isAlive)
        assertFalse("dispatch thread did not finish", caller.isAlive)
        assertEquals(listOf("send-start", "send-finish", "revoke-cleanup"), order.toList())
    }
}

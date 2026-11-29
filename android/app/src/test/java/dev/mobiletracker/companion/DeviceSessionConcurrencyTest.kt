package dev.mobiletracker.companion

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant
import java.util.concurrent.CountDownLatch
import java.util.concurrent.TimeUnit
import java.util.concurrent.atomic.AtomicInteger
import java.util.concurrent.atomic.AtomicReference

class DeviceSessionConcurrencyTest {
    @Test
    fun notificationRevocationLatchDoesNotWaitForCredentialRefreshLock() {
        DeviceCredentialOperationLock.notificationCollectionRevokedInProcess = false
        val monitorHeld = CountDownLatch(1)
        val releaseMonitor = CountDownLatch(1)
        val setterReturned = CountDownLatch(1)
        val holder = Thread {
            synchronized(DeviceCredentialOperationLock.monitor) {
                monitorHeld.countDown()
                check(releaseMonitor.await(3, TimeUnit.SECONDS))
            }
        }
        holder.start()
        assertTrue("credential monitor was not acquired", monitorHeld.await(2, TimeUnit.SECONDS))

        val revoker = Thread {
            DeviceCredentialOperationLock.onNotificationCollectionRevocationStarted()
            setterReturned.countDown()
        }
        try {
            revoker.start()
            assertTrue("revocation latch must close without waiting for refresh", setterReturned.await(250, TimeUnit.MILLISECONDS))
            assertTrue(DeviceCredentialOperationLock.notificationCollectionRevokedInProcess)
        } finally {
            releaseMonitor.countDown()
            holder.join(2_000)
            revoker.join(2_000)
        }
        assertFalse("credential monitor holder did not finish", holder.isAlive)
        assertFalse("revocation setter did not finish", revoker.isAlive)
    }

    @Test
    fun storedRevocationCredentialsNeverStartsNetworkRefresh() {
        val now = Instant.now()
        val expiredAccess = credentials(
            access = "a".repeat(48),
            accessExpiry = now.minusSeconds(1),
            refresh = "b".repeat(48),
            refreshExpiry = now.plusSeconds(3600),
        )
        val backing = InMemoryCredentialBacking(expiredAccess)
        val storage = InMemoryCredentialStorage(backing)
        val refreshCalls = AtomicInteger()
        val api = object : DeviceSessionApi {
            override fun refresh(refreshToken: String): ApiResponse {
                refreshCalls.incrementAndGet()
                error("storedRevocationCredentials must never perform network refresh")
            }
        }

        val current = DeviceSession(api, storage).storedCredentialsForRevocation()

        assertEquals(expiredAccess, current)
        assertEquals(0, refreshCalls.get())
    }

    @Test
    fun separateSessionsCannotRefreshTheSameTokenConcurrently() {
        val now = Instant.now()
        val initial = credentials(
            access = "a".repeat(48),
            accessExpiry = now.minusSeconds(1),
            refresh = "b".repeat(48),
            refreshExpiry = now.plusSeconds(3600),
        )
        val rotated = credentials(
            access = "c".repeat(48),
            accessExpiry = now.plusSeconds(600),
            refresh = "d".repeat(48),
            refreshExpiry = now.plusSeconds(7200),
        )
        val backing = InMemoryCredentialBacking(initial)
        val firstStore = InMemoryCredentialStorage(backing)
        val secondStore = InMemoryCredentialStorage(backing)
        val refreshCalls = AtomicInteger()
        val refreshEntered = CountDownLatch(1)
        val releaseRefresh = CountDownLatch(1)
        val api = object : DeviceSessionApi {
            override fun refresh(refreshToken: String): ApiResponse {
                assertEquals(initial.refreshToken, refreshToken)
                refreshCalls.incrementAndGet()
                refreshEntered.countDown()
                check(releaseRefresh.await(3, TimeUnit.SECONDS))
                return ApiResponse(200, "rotated")
            }
        }
        val parseRotated: (String, Instant) -> DeviceCredentials? = { body, _ -> if (body == "rotated") rotated else null }
        val firstSession = DeviceSession(api, firstStore, parseRotated)
        val secondSession = DeviceSession(api, secondStore, parseRotated)
        val firstResult = AtomicReference<DeviceCredentials?>()
        val secondResult = AtomicReference<DeviceCredentials?>()
        val secondStarted = CountDownLatch(1)

        val first = Thread { firstResult.set(firstSession.credentials()) }
        val second = Thread {
            secondStarted.countDown()
            secondResult.set(secondSession.credentials())
        }

        first.start()
        assertTrue("first refresh did not start", refreshEntered.await(2, TimeUnit.SECONDS))
        second.start()
        assertTrue("second caller did not start", secondStarted.await(2, TimeUnit.SECONDS))
        assertTrue("second session must block on the process-wide credential lock", awaitBlocked(second))
        assertEquals("only the first caller may enter refresh", 1, refreshCalls.get())

        releaseRefresh.countDown()
        first.join(2_000)
        second.join(2_000)

        assertFalse("first caller did not finish", first.isAlive)
        assertFalse("second caller did not finish", second.isAlive)
        assertEquals("the same refresh token must be submitted only once", 1, refreshCalls.get())
        assertNotNull(firstResult.get())
        assertNotNull(secondResult.get())
        assertEquals(rotated.accessToken, firstResult.get()?.accessToken)
        assertEquals(rotated.accessToken, secondResult.get()?.accessToken)
        assertEquals(rotated.refreshToken, backing.current?.refreshToken)
    }

    private fun awaitBlocked(thread: Thread): Boolean {
        val deadline = System.nanoTime() + TimeUnit.SECONDS.toNanos(2)
        while (System.nanoTime() < deadline) {
            if (thread.state == Thread.State.BLOCKED) return true
            if (!thread.isAlive) return false
            Thread.yield()
        }
        return thread.state == Thread.State.BLOCKED
    }

    private fun credentials(
        access: String,
        accessExpiry: Instant,
        refresh: String,
        refreshExpiry: Instant,
    ) = DeviceCredentials(
        deviceId = "123e4567-e89b-42d3-a456-426614174000",
        accessToken = access,
        accessExpiresAt = accessExpiry.toString(),
        refreshToken = refresh,
        refreshExpiresAt = refreshExpiry.toString(),
    )

    private class InMemoryCredentialBacking(@Volatile var current: DeviceCredentials?, @Volatile var uncertain: Boolean = false)

    private class InMemoryCredentialStorage(private val backing: InMemoryCredentialBacking) : DeviceCredentialStorage {

        override fun read(): DeviceCredentials? = backing.current
        override fun write(credentials: DeviceCredentials) { backing.current = credentials; backing.uncertain = false }
        override fun clear() { backing.current = null; backing.uncertain = false }
        override fun isRefreshUncertain(): Boolean = backing.uncertain
        override fun markRefreshUncertain() { backing.uncertain = true }
    }
}

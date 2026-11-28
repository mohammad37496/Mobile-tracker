package dev.mobiletracker.companion

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.IOException
import java.time.Instant
import java.util.concurrent.atomic.AtomicInteger

class DeviceSessionRefreshFailureTest {
    private val now = Instant.now()
    private val initial = credentials("a", now.minusSeconds(1), "b", now.plusSeconds(3600))
    private val rotated = credentials("c", now.plusSeconds(600), "d", now.plusSeconds(7200))
    private val parse: (String, Instant) -> DeviceCredentials? = { body, _ -> if (body == "valid") rotated else null }

    @Test fun ioExceptionPreservesCredentialsAndPersistsUncertaintyWithoutRetrying() {
        val store = MemoryStore(initial)
        val calls = AtomicInteger()
        val session = session(store) { calls.incrementAndGet(); throw IOException("connection lost after request") }

        assertNull(session.credentials())
        assertEquals(initial, store.current)
        assertTrue(store.uncertain)
        assertNull(session.credentials())
        assertEquals("uncertain refresh must never be replayed", 1, calls.get())
    }

    @Test fun serverFailuresPreserveCredentialsAndRequirePasswordLogin() {
        listOf(500, 502, 503).forEach { status ->
            val store = MemoryStore(initial)
            val calls = AtomicInteger()
            val session = session(store) { calls.incrementAndGet(); ApiResponse(status, "server error") }
            assertNull("HTTP $status", session.credentials())
            assertEquals("HTTP $status", initial, store.current)
            assertTrue("HTTP $status", store.uncertain)
            assertNull("HTTP $status must not retry", session.credentials())
            assertEquals("HTTP $status", 1, calls.get())
        }
    }

    @Test fun rateLimitPreservesTokenWithoutMarkingItUncertain() {
        val store = MemoryStore(initial)
        val session = session(store) { ApiResponse(429, "rate limited") }
        assertNull(session.credentials())
        assertEquals(initial, store.current)
        assertFalse(store.uncertain)
    }

    @Test fun definitiveInvalidAndReplayResponsesClearCredentialFamily() {
        listOf(401, 409).forEach { status ->
            val store = MemoryStore(initial)
            val session = session(store) { ApiResponse(status, "invalid/replayed") }
            assertNull("HTTP $status", session.credentials())
            assertNull("HTTP $status", store.current)
            assertFalse("HTTP $status", store.uncertain)
        }
    }

    @Test fun malformedSuccessResponseIsAmbiguousAndDoesNotEraseCredentials() {
        val store = MemoryStore(initial)
        val session = session(store) { ApiResponse(200, "not valid rotated credentials") }
        assertNull(session.credentials())
        assertEquals(initial, store.current)
        assertTrue(store.uncertain)
    }

    @Test fun successfulDirectLoginReplacesCredentialsAndClearsUncertainty() {
        val store = MemoryStore(initial).apply { uncertain = true }
        val session = DeviceSession(
            api = object : DeviceSessionApi { override fun refresh(refreshToken: String) = error("not used") },
            store = store,
            parseIssuedCredentials = { body, _ -> if (body == "login") rotated else null },
        )
        assertTrue(session.saveDeviceCredentials(ApiResponse(201, "login")))
        assertEquals(rotated, store.current)
        assertFalse(store.uncertain)
    }

    private fun session(store: MemoryStore, refresh: () -> ApiResponse) = DeviceSession(
        api = object : DeviceSessionApi { override fun refresh(refreshToken: String) = refresh() },
        store = store,
        parseRefreshCredentials = parse,
    )

    private fun credentials(access: String, accessExpiry: Instant, refresh: String, refreshExpiry: Instant) =
        DeviceCredentials("123e4567-e89b-42d3-a456-426614174000", access.repeat(48), accessExpiry.toString(), refresh.repeat(48), refreshExpiry.toString())

    private class MemoryStore(@Volatile var current: DeviceCredentials?, @Volatile var uncertain: Boolean = false) : DeviceCredentialStorage {
        override fun read() = current
        override fun write(credentials: DeviceCredentials) { current = credentials; uncertain = false }
        override fun clear() { current = null; uncertain = false }
        override fun isRefreshUncertain() = uncertain
        override fun markRefreshUncertain() { uncertain = true }
    }
}

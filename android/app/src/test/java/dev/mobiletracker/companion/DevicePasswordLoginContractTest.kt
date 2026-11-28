package dev.mobiletracker.companion

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.Instant

class DevicePasswordLoginContractTest {
    private val now = Instant.parse("2026-11-28T12:00:00Z")
    @Test fun acceptsTheBackendPasswordLoginCredentialFields() {
        val credentials = DeviceCredentials(
            "123e4567-e89b-42d3-a456-426614174000", "a".repeat(43), now.plusSeconds(300).toString(),
            "b".repeat(43), now.plusSeconds(2592000).toString(),
        )
        assertTrue(DeviceCredentialValidation.isValid(credentials, now))
        assertEquals("123e4567-e89b-42d3-a456-426614174000", credentials.deviceId)
        assertEquals("a".repeat(43), credentials.accessToken)
        assertEquals("b".repeat(43), credentials.refreshToken)
    }

    @Test fun rejectsIncompleteOrExpiredPasswordLoginResponses() {
        val valid = DeviceCredentials(
            "123e4567-e89b-42d3-a456-426614174000", "a".repeat(43), now.plusSeconds(300).toString(),
            "b".repeat(43), now.plusSeconds(2592000).toString(),
        )
        assertFalse(DeviceCredentialValidation.isValid(valid.copy(refreshToken = ""), now))
        assertFalse(DeviceCredentialValidation.isValid(valid.copy(accessExpiresAt = now.minusSeconds(1).toString()), now))
        assertFalse(DeviceCredentialValidation.isValid(valid.copy(deviceId = "not-a-uuid"), now))
    }
}

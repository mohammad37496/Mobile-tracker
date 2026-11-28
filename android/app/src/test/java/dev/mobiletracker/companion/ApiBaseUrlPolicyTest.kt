package dev.mobiletracker.companion

import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Test

class ApiBaseUrlPolicyTest {
    @Test
    fun acceptsHttpsBaseAndRemovesTrailingSlash() {
        assertEquals("https://api.example.test/v1", ApiBaseUrlPolicy.normalize(" https://api.example.test/v1/ "))
    }

    @Test
    fun packagedApplicationAlwaysHasAValidApiEndpoint() {
        assertEquals(BuildConfig.API_BASE_URL, ApiBaseUrlPolicy.normalize(BuildConfig.API_BASE_URL))
    }

    @Test
    fun rejectsMissingEndpointAndNonHttpsSchemes() {
        assertThrows(IllegalArgumentException::class.java) { ApiBaseUrlPolicy.normalize("") }
        assertThrows(IllegalArgumentException::class.java) { ApiBaseUrlPolicy.normalize("http://api.example.test") }
    }

    @Test
    fun rejectsEmbeddedCredentialsAndQueryParameters() {
        assertThrows(IllegalArgumentException::class.java) { ApiBaseUrlPolicy.normalize("https://user:pass@api.example.test") }
        assertThrows(IllegalArgumentException::class.java) { ApiBaseUrlPolicy.normalize("https://api.example.test?token=secret") }
        assertThrows(IllegalArgumentException::class.java) { ApiBaseUrlPolicy.normalize("https://api.example.test") }
        assertThrows(IllegalArgumentException::class.java) { ApiBaseUrlPolicy.normalize("https://api.example.test/admin") }
        assertThrows(IllegalArgumentException::class.java) { ApiBaseUrlPolicy.normalize("https://api.example.test/v1#fragment") }
    }
}

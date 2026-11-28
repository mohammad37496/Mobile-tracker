package dev.mobiletracker.companion

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DeviceInfoMappingTest {
    @Test
    fun deviceHealthMetadataContainsOnlyTheFiveBoundedApprovedFields() {
        val metadata = DeviceInfoMapping.create(
            manufacturer = "M".repeat(100),
            model = "Model-X",
            androidVersion = "15",
            androidSdk = 35,
            appVersion = "2.4.0",
        )

        assertEquals(setOf("manufacturer", "model", "androidVersion", "androidSdk", "appVersion"), metadata.asMap().keys)
        assertEquals(80, metadata.manufacturer.length)
        assertEquals("Model-X", metadata.model)
        assertEquals("15", metadata.androidVersion)
        assertEquals(35, metadata.androidSdk)
        assertEquals("2.4.0", metadata.appVersion)
        assertFalse(metadata.asMap().keys.any { it.contains("location", ignoreCase = true) || it.contains("package", ignoreCase = true) || it.contains("file", ignoreCase = true) })
    }

    @Test
    fun missingDeviceMetadataUsesBoundedUnknownValues() {
        val metadata = DeviceInfoMapping.create(null, " ", null, 0, null)
        assertEquals("unknown", metadata.manufacturer)
        assertEquals("unknown", metadata.model)
        assertEquals("unknown", metadata.androidVersion)
        assertTrue(metadata.androidSdk >= 1)
        assertEquals("unknown", metadata.appVersion)
    }
}

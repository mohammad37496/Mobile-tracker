package dev.mobiletracker.companion

import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.Closeable

class NotificationMetadataStoreContractTest {
    @Test
    fun notificationMetadataStoreSupportsScopedUseAndGuaranteedClose() {
        assertTrue(Closeable::class.java.isAssignableFrom(NotificationMetadataStore::class.java))
    }
}

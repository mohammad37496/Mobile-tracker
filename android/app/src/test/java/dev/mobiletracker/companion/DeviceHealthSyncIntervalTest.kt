package dev.mobiletracker.companion

import org.junit.Assert.assertEquals
import org.junit.Test

class DeviceHealthSyncIntervalTest {
    @Test fun acceptsOnlySupportedIntervals() {
        assertEquals(15, DeviceHealthSyncPolicy.normalizeInterval(15))
        assertEquals(30, DeviceHealthSyncPolicy.normalizeInterval(30))
        assertEquals(60, DeviceHealthSyncPolicy.normalizeInterval(60))
        assertEquals(15, DeviceHealthSyncPolicy.normalizeInterval(20))
    }

    @Test fun mapsSelectedIntervalsToMilliseconds() {
        assertEquals(15 * 60 * 1000L, DeviceHealthSyncPolicy.intervalMillis(15))
        assertEquals(30 * 60 * 1000L, DeviceHealthSyncPolicy.intervalMillis(30))
        assertEquals(60 * 60 * 1000L, DeviceHealthSyncPolicy.intervalMillis(60))
    }
}

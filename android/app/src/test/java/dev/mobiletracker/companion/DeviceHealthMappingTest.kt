package dev.mobiletracker.companion

import android.os.BatteryManager
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class DeviceHealthMappingTest {
    @Test
    fun batteryCapacityPrefersValidBatteryManagerValue() {
        assertEquals(75, DeviceHealthMapping.batteryPercent(75, 10, 100))
    }

    @Test
    fun batteryCapacityFallsBackToLevelAndScale() {
        assertEquals(50, DeviceHealthMapping.batteryPercent(Int.MIN_VALUE, 1, 2))
        assertNull(DeviceHealthMapping.batteryPercent(Int.MIN_VALUE, null, null))
        assertNull(DeviceHealthMapping.batteryPercent(Int.MIN_VALUE, 1, 0))
    }

    @Test
    fun chargingStateIsMappedWithoutGuessingUnknown() {
        assertTrue(DeviceHealthMapping.charging(BatteryManager.BATTERY_STATUS_CHARGING) == true)
        assertTrue(DeviceHealthMapping.charging(BatteryManager.BATTERY_STATUS_FULL) == true)
        assertFalse(DeviceHealthMapping.charging(BatteryManager.BATTERY_STATUS_DISCHARGING) == true)
        assertNull(DeviceHealthMapping.charging(-1))
    }

}

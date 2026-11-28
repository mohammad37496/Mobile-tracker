package dev.mobiletracker.companion

import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.os.BatteryManager

internal data class DeviceHealthSnapshot(
    val batteryPercent: Int?,
    val charging: Boolean?,
)

internal object DeviceHealthMapping {
    fun batteryPercent(capacity: Int, level: Int?, scale: Int?): Int? {
        if (capacity in 0..100) return capacity
        if (level == null || scale == null || level < 0 || scale <= 0) return null
        return ((level * 100f) / scale).toInt().coerceIn(0, 100)
    }

    fun charging(status: Int?): Boolean? = when (status) {
        BatteryManager.BATTERY_STATUS_CHARGING, BatteryManager.BATTERY_STATUS_FULL -> true
        BatteryManager.BATTERY_STATUS_DISCHARGING, BatteryManager.BATTERY_STATUS_NOT_CHARGING -> false
        else -> null
    }

}

/** Reads only battery percentage and charging state; it does not persist or transmit anything. */
internal object DeviceHealthReader {
    fun read(context: Context): DeviceHealthSnapshot {
        val batteryManager = context.getSystemService(BatteryManager::class.java)
        val batteryIntent = context.registerReceiver(null, IntentFilter(Intent.ACTION_BATTERY_CHANGED))
        val capacity = batteryManager?.getIntProperty(BatteryManager.BATTERY_PROPERTY_CAPACITY) ?: Int.MIN_VALUE
        val level = batteryIntent?.getIntExtra(BatteryManager.EXTRA_LEVEL, -1)
        val scale = batteryIntent?.getIntExtra(BatteryManager.EXTRA_SCALE, -1)
        val status = batteryIntent?.getIntExtra(BatteryManager.EXTRA_STATUS, -1)
        val batteryPercent = DeviceHealthMapping.batteryPercent(capacity, level, scale)

        return DeviceHealthSnapshot(
            batteryPercent = batteryPercent,
            charging = DeviceHealthMapping.charging(status),
        )
    }
}

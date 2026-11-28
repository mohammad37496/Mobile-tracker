package dev.mobiletracker.companion

import android.content.Context
import android.content.pm.PackageManager
import android.os.Build
import org.json.JSONObject

/** Reads only the five basic device metadata fields explicitly covered by device-health consent. */
object DeviceInfoReader {
    fun read(context: Context): JSONObject {
        val packageInfo = runCatching {
            if (Build.VERSION.SDK_INT >= 33) {
                context.packageManager.getPackageInfo(
                    context.packageName,
                    PackageManager.PackageInfoFlags.of(0),
                )
            } else {
                @Suppress("DEPRECATION")
                context.packageManager.getPackageInfo(context.packageName, 0)
            }
        }.getOrNull()
        val manufacturer = Build.MANUFACTURER.orEmpty().ifBlank { "unknown" }.take(80)
        val model = Build.MODEL.orEmpty().ifBlank { "unknown" }.take(80)
        val androidVersion = Build.VERSION.RELEASE.orEmpty().ifBlank { "unknown" }.take(40)
        val appVersion = packageInfo?.versionName.orEmpty().ifBlank { "unknown" }.take(40)
        return JSONObject()
            .put("manufacturer", manufacturer)
            .put("model", model)
            .put("androidVersion", androidVersion)
            .put("androidSdk", Build.VERSION.SDK_INT)
            .put("appVersion", appVersion)
    }
}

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
        val metadata = DeviceInfoMapping.create(
            manufacturer = Build.MANUFACTURER,
            model = Build.MODEL,
            androidVersion = Build.VERSION.RELEASE,
            androidSdk = Build.VERSION.SDK_INT,
            appVersion = packageInfo?.versionName,
        )
        return JSONObject(metadata.asMap())
    }
}

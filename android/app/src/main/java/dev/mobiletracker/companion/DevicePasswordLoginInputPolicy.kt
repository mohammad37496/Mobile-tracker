package dev.mobiletracker.companion

internal object DevicePasswordLoginInputPolicy {
    fun isValid(username: String, password: String): Boolean =
        username.isNotBlank() && username.length in 1..80 && password.length in 12..1024
}

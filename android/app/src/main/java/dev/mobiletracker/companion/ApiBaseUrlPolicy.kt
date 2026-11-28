package dev.mobiletracker.companion

import java.net.URI

internal object ApiBaseUrlPolicy {
    fun normalize(value: String): String {
        val trimmed = value.trim().trimEnd('/')
        require(trimmed.isNotEmpty()) { "API address is not configured" }
        val uri = URI(trimmed)
        require(uri.scheme.equals("https", ignoreCase = true)) { "API must use HTTPS" }
        require(!uri.host.isNullOrBlank() && uri.userInfo == null) { "API address is invalid" }
        require(uri.query == null && uri.fragment == null) { "API address must be an origin or base path" }
        require(uri.path.trimEnd('/').endsWith("/v1")) { "API address must include the /v1 base path" }
        return trimmed
    }
}

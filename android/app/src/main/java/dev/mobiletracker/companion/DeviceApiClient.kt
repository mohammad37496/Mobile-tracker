package dev.mobiletracker.companion

import org.json.JSONObject
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import java.time.Instant
import java.util.UUID

internal data class ApiResponse(val status: Int, val body: String)

/** Synchronous contract client. Call from an IO executor; HTTPS and host validation are mandatory. */
internal class DeviceApiClient(baseUrl: String) : DeviceSessionApi {
    private val base = ApiBaseUrlPolicy.normalize(baseUrl)

    fun loginDevice(
        username: String,
        password: String,
        installationId: String,
        deviceInfo: JSONObject,
        label: String,
        privacyNoticeVersion: String,
        privacyNoticeAcceptedAt: String,
    ): ApiResponse = request(
        "POST", "/auth/device/login",
        JSONObject().put("username", username).put("password", password)
            .put("installationId", installationId).put("deviceInfo", deviceInfo).put("label", label)
            .put("privacyNoticeVersion", privacyNoticeVersion).put("privacyNoticeAcceptedAt", privacyNoticeAcceptedAt),
    )

    override fun refresh(refreshToken: String): ApiResponse = request(
        "POST", "/auth/device/refresh",
        JSONObject().put("refreshToken", refreshToken).put("requestId", UUID.randomUUID().toString()),
    )

    fun deviceProfile(accessToken: String) = request("GET", "/devices/me", token = accessToken)

    fun readPublicPrivacyNotice() = request("GET", "/privacy-notice")

    fun reportCapabilities(
        accessToken: String,
        capability: String,
        enabled: Boolean,
        expectedVersion: Long,
        consentVersion: String,
        osPermissionState: String,
        userActionAt: String,
    ) = request("PUT", "/devices/me/capabilities/$capability/consent", JSONObject()
        .put("enabled", enabled).put("expectedVersion", expectedVersion)
        .put("consentVersion", consentVersion).put("osPermissionState", osPermissionState)
        .put("userActionAt", userActionAt), accessToken)

    fun readCapabilities(accessToken: String) = request("GET", "/devices/me/capabilities", token = accessToken)

    fun readPrivacyNotice(accessToken: String) = request("GET", "/devices/me/privacy-notice", token = accessToken)

    fun acceptPrivacyNotice(accessToken: String, version: String, acceptedAt: String) = request(
        "POST", "/devices/me/privacy-notice",
        JSONObject().put("version", version).put("acceptedAt", acceptedAt), accessToken,
    )

    fun notificationApps(accessToken: String) = request("GET", "/devices/me/notification-apps", token = accessToken)

    fun notificationMetadata(accessToken: String, events: org.json.JSONArray) = request(
        "POST", "/devices/me/notification-metadata", JSONObject().put("events", events), accessToken,
    )

    fun heartbeat(accessToken: String, sequence: Long, batteryPercent: Int?, charging: Boolean?, deviceInfo: JSONObject? = null) =
        request("POST", "/devices/me/heartbeat", JSONObject()
            .put("requestId", UUID.randomUUID().toString()).put("sequence", sequence)
            .put("observedAt", Instant.now().toString())
            .apply {
                if (batteryPercent != null) put("batteryPercent", batteryPercent)
                if (charging != null) put("charging", charging)
                if (deviceInfo != null) put("deviceInfo", deviceInfo)
            }, accessToken)

    fun unlink(accessToken: String) = request("DELETE", "/devices/me", token = accessToken)

    fun registerPushToken(pushToken: String, accessToken: String) = request(
        "POST", "/devices/me/push-token", JSONObject().put("token", pushToken), accessToken,
    )

    fun removePushToken(accessToken: String) = request("DELETE", "/devices/me/push-token", token = accessToken)

    private fun request(method: String, path: String, body: JSONObject? = null, token: String? = null): ApiResponse {
        val connection = (URL(base + path).openConnection() as HttpURLConnection).apply {
            requestMethod = method
            connectTimeout = CONNECT_TIMEOUT_MS
            readTimeout = READ_TIMEOUT_MS
            useCaches = false
            instanceFollowRedirects = false
            setRequestProperty("Accept", "application/json")
            setRequestProperty("Cache-Control", "no-store")
            if (token != null) setRequestProperty("Authorization", "Bearer $token")
            if (body != null) {
                doOutput = true
                setRequestProperty("Content-Type", "application/json; charset=utf-8")
            }
        }
        try {
            if (body != null) connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
            val status = connection.responseCode
            val stream = if (status in 200..399) connection.inputStream else connection.errorStream
            val response = stream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
            return ApiResponse(status, response)
        } catch (error: IOException) {
            throw IOException("Mobile Tracker API request failed", error)
        } finally {
            connection.disconnect()
        }
    }

    private companion object {
        const val CONNECT_TIMEOUT_MS = 10_000
        const val READ_TIMEOUT_MS = 15_000
    }
}

internal interface DeviceSessionApi {
    fun refresh(refreshToken: String): ApiResponse
}

internal interface DeviceCredentialStorage {
    fun read(): DeviceCredentials?
    fun write(credentials: DeviceCredentials)
    fun clear()
    fun isRefreshUncertain(): Boolean
    fun markRefreshUncertain()
}

/** One monitor shared by every session/store instance in this Android process. */
internal object DeviceCredentialOperationLock {
    val monitor = Any()
    private val healthConsentRequests = DeviceConsentRequestGeneration()
    @Volatile var refreshUncertainInProcess: Boolean = false
    @Volatile var notificationCollectionRevokedInProcess: Boolean = false
    @Volatile var healthCollectionRevokedInProcess: Boolean = false

    fun onCredentialsPersisted() = synchronized(monitor) {
        refreshUncertainInProcess = false
    }

    fun onExplicitNotificationConsentPersisted() {
        notificationCollectionRevokedInProcess = false
    }

    fun onExplicitHealthConsentPersisted(generation: Long) {
        healthConsentRequests.ifCurrent(generation) { healthCollectionRevokedInProcess = false }
    }

    fun beginHealthConsentRequest(onStarted: () -> Unit): Long = healthConsentRequests.begin {
        healthCollectionRevokedInProcess = true
        onStarted()
    }

    fun beginHealthCollectionRevocation(onStarted: () -> Unit): Long = healthConsentRequests.begin {
        healthCollectionRevokedInProcess = true
        onStarted()
    }

    fun isCurrentHealthConsentRequest(generation: Long): Boolean = healthConsentRequests.isCurrent(generation)

    fun <T> ifCurrentHealthConsentRequest(generation: Long, action: () -> T): T? =
        healthConsentRequests.ifCurrent(generation, action)

    // These are volatile safety latches. They must be writable without waiting for a refresh
    // request that holds monitor while doing blocking network I/O.
    fun onNotificationCollectionRevocationStarted() {
        notificationCollectionRevokedInProcess = true
    }

    fun onHealthCollectionRevocationStarted() {
        beginHealthCollectionRevocation {}
    }

    fun onHealthConsentRequestStarted() {
        // Keep local health reads blocked until the new server consent is durably recorded.
        beginHealthConsentRequest {}
    }

    fun onNewEnrollmentStarted() {
        // A new credential family is not evidence of fresh consent for either capability.
        healthConsentRequests.begin {
            notificationCollectionRevokedInProcess = true
            healthCollectionRevokedInProcess = true
        }
    }

    fun onCollectionRevocationStarted() {
        healthConsentRequests.begin {
            notificationCollectionRevokedInProcess = true
            healthCollectionRevokedInProcess = true
        }
    }
}

/** Rotates credentials atomically and never replays a possibly-consumed refresh token. */
internal class DeviceSession(
    private val api: DeviceSessionApi,
    private val store: DeviceCredentialStorage,
    private val parseRefreshCredentials: (String, Instant) -> DeviceCredentials? = DeviceCredentialValidation::parse,
    private val parseIssuedCredentials: (String, Instant) -> DeviceCredentials? = DeviceCredentialValidation::parse,
) {
    /** Best-effort pre-revocation snapshot; never refreshes and may contain an expired access token. */
    fun storedCredentialsForRevocation(): DeviceCredentials? = synchronized(DeviceCredentialOperationLock.monitor) {
        if (store.isRefreshUncertain()) return@synchronized null
        store.read()
    }

    fun credentials(): DeviceCredentials? {
        return synchronized(DeviceCredentialOperationLock.monitor) {
        if (store.isRefreshUncertain()) return null
        val current = store.read() ?: return null
        val now = Instant.now()
        val accessExpiry = runCatching { Instant.parse(current.accessExpiresAt) }.getOrNull()
        val refreshExpiry = runCatching { Instant.parse(current.refreshExpiresAt) }.getOrNull()
        if (!DeviceCredentialValidation.isRefreshable(current, now) || accessExpiry == null || refreshExpiry == null || !refreshExpiry.isAfter(now)) {
            store.clear()
            return null
        }
        if (accessExpiry.isAfter(now.plusSeconds(30))) return current
        val response = runCatching { api.refresh(current.refreshToken) }.getOrElse {
            store.markRefreshUncertain()
            return null
        }
        if (response.status != 200) {
            when {
                response.status == 429 -> Unit // Rate limiting happens before token rotation.
                DeviceRefreshPolicy.shouldClearCredentials(response.status) -> store.clear()
                else -> store.markRefreshUncertain()
            }
            return null
        }
        val rotated = parseRefreshCredentials(response.body, now) ?: run {
            store.markRefreshUncertain()
            return null
        }
        return runCatching { store.write(rotated); rotated }.getOrElse {
            // The server may already have consumed the old token; retain ciphertext but require
            // a fresh password login rather than retrying it.
            runCatching { store.markRefreshUncertain() }
            null
        }
        }
    }

    fun saveDeviceCredentials(response: ApiResponse): Boolean {
        return synchronized(DeviceCredentialOperationLock.monitor) {
        if (response.status != 201) return false
        val credentials = parseIssuedCredentials(response.body, Instant.now()) ?: return false
        return runCatching { store.write(credentials); true }.getOrDefault(false)
        }
    }

    fun revokeLocal() = synchronized(DeviceCredentialOperationLock.monitor) { store.clear() }
}

internal object DeviceRefreshPolicy {
    fun shouldClearCredentials(status: Int): Boolean = status == 401 || status == 409
}

internal object DeviceUnlinkPolicy {
    fun shouldClearLocalCredentials(status: Int): Boolean = status == 204
}

internal object DeviceCredentialValidation {
    fun parse(body: String, now: Instant = Instant.now()): DeviceCredentials? = runCatching {
        val json = JSONObject(body)
        val credentials = DeviceCredentials(
            json.getString("deviceId"), json.getString("accessToken"), json.getString("accessExpiresAt"),
            json.getString("refreshToken"), json.getString("refreshExpiresAt"),
        )
        require(isValid(credentials, now))
        credentials
    }.getOrNull()

    fun isRefreshable(credentials: DeviceCredentials, now: Instant): Boolean = runCatching {
        val accessExpiry = Instant.parse(credentials.accessExpiresAt)
        val refreshExpiry = Instant.parse(credentials.refreshExpiresAt)
        credentials.deviceId.matches(DEVICE_ID) && credentials.accessToken.length >= 32 &&
            credentials.refreshToken.length >= 32 && accessExpiry.isBefore(refreshExpiry) && refreshExpiry.isAfter(now)
    }.getOrDefault(false)

    fun isValid(credentials: DeviceCredentials, now: Instant): Boolean = isRefreshable(credentials, now) &&
        runCatching { Instant.parse(credentials.accessExpiresAt).isAfter(now.plusSeconds(30)) }.getOrDefault(false)

    fun canUseForCollection(
        credentials: DeviceCredentials?,
        refreshUncertain: Boolean,
        collectionRevoked: Boolean,
        now: Instant,
    ): Boolean = !refreshUncertain && !collectionRevoked && credentials?.let { isRefreshable(it, now) } == true

    private val DEVICE_ID = Regex("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[1-8][0-9a-fA-F]{3}-[89aAbB][0-9a-fA-F]{3}-[0-9a-fA-F]{12}")
}

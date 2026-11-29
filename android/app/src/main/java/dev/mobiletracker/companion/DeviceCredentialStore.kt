package dev.mobiletracker.companion

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONObject
import java.security.KeyStore
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal data class DeviceCredentials(
    val deviceId: String,
    val accessToken: String,
    val accessExpiresAt: String,
    val refreshToken: String,
    val refreshExpiresAt: String,
)

/** Stores rotating device credentials as AES-GCM ciphertext under a non-exportable Keystore key. */
internal class DeviceCredentialStore(context: Context) : DeviceCredentialStorage {
    private val preferences = context.getSharedPreferences("device-session-v1", Context.MODE_PRIVATE)

    override fun read(): DeviceCredentials? = synchronized(DeviceCredentialOperationLock.monitor) {
        val encoded = preferences.getString(CREDENTIALS_KEY, null) ?: return@synchronized null
        try {
            val packed = Base64.decode(encoded, Base64.NO_WRAP)
            require(packed.size > IV_BYTES)
            val iv = packed.copyOfRange(0, IV_BYTES)
            val ciphertext = packed.copyOfRange(IV_BYTES, packed.size)
            val cipher = Cipher.getInstance(TRANSFORMATION)
            cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(TAG_BITS, iv))
            val json = JSONObject(String(cipher.doFinal(ciphertext), Charsets.UTF_8))
            DeviceCredentials(
                deviceId = json.getString("deviceId"),
                accessToken = json.getString("accessToken"),
                accessExpiresAt = json.getString("accessExpiresAt"),
                refreshToken = json.getString("refreshToken"),
                refreshExpiresAt = json.getString("refreshExpiresAt"),
            )
        } catch (_: Exception) {
            clear()
            null
        }
    }

    override fun write(credentials: DeviceCredentials) = synchronized(DeviceCredentialOperationLock.monitor) {
        require(credentials.deviceId.isNotBlank())
        require(credentials.accessToken.length >= 32 && credentials.refreshToken.length >= 32)
        val json = JSONObject()
            .put("deviceId", credentials.deviceId)
            .put("accessToken", credentials.accessToken)
            .put("accessExpiresAt", credentials.accessExpiresAt)
            .put("refreshToken", credentials.refreshToken)
            .put("refreshExpiresAt", credentials.refreshExpiresAt)
            .toString()
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, key())
        val packed = cipher.iv + cipher.doFinal(json.toByteArray(Charsets.UTF_8))
        check(preferences.edit()
            .putString(CREDENTIALS_KEY, Base64.encodeToString(packed, Base64.NO_WRAP))
            .remove(REFRESH_UNCERTAIN_KEY)
            .commit()) {
            "Unable to persist encrypted device credentials"
        }
        // A successful login/refresh is not a new notification-consent action.
        // Keep the collection-revoked latch until the user explicitly opts in again.
        DeviceCredentialOperationLock.onCredentialsPersisted()
    }

    override fun isRefreshUncertain(): Boolean = synchronized(DeviceCredentialOperationLock.monitor) {
        DeviceCredentialOperationLock.refreshUncertainInProcess || preferences.getBoolean(REFRESH_UNCERTAIN_KEY, false)
    }

    /** Notification capture must stop after unlink even if a consent-preference write failed. */
    fun hasUsableSession(): Boolean = synchronized(DeviceCredentialOperationLock.monitor) {
        if (DeviceCredentialOperationLock.notificationCollectionRevokedInProcess) return@synchronized false
        DeviceCredentialValidation.canUseForCollection(
            read(), isRefreshUncertain(), DeviceCredentialOperationLock.notificationCollectionRevokedInProcess, java.time.Instant.now(),
        )
    }

    fun hasUsableHealthSession(): Boolean = synchronized(DeviceCredentialOperationLock.monitor) {
        if (DeviceCredentialOperationLock.healthCollectionRevokedInProcess) return@synchronized false
        DeviceCredentialValidation.canUseForCollection(
            read(), isRefreshUncertain(), DeviceCredentialOperationLock.healthCollectionRevokedInProcess, java.time.Instant.now(),
        )
    }

    override fun markRefreshUncertain() = synchronized(DeviceCredentialOperationLock.monitor) {
        // Set the process latch first so a failed disk commit still blocks refresh retries until
        // the process exits; the persisted flag carries the fail-closed state across restarts.
        DeviceCredentialOperationLock.refreshUncertainInProcess = true
        check(preferences.edit().putBoolean(REFRESH_UNCERTAIN_KEY, true).commit()) {
            "Unable to persist refresh uncertainty state"
        }
    }

    override fun clear() = synchronized(DeviceCredentialOperationLock.monitor) {
        // The in-process latch closes the capture gate even if both durable cleanup operations fail.
        // At least one of the preference removal or Keystore key deletion must succeed to protect a restart.
        DeviceCredentialOperationLock.onCollectionRevocationStarted()
        val preferencesCleared = runCatching {
            check(preferences.edit().remove(CREDENTIALS_KEY).remove(REFRESH_UNCERTAIN_KEY).commit())
        }.isSuccess
        val keyDeleted = runCatching {
            val store = KeyStore.getInstance(ANDROID_KEY_STORE).apply { load(null) }
            if (store.containsAlias(KEY_ALIAS)) store.deleteEntry(KEY_ALIAS)
            true
        }.getOrDefault(false)
        if (!preferencesCleared && !keyDeleted) throw IllegalStateException("Unable to clear device credentials")
        if (preferencesCleared) DeviceCredentialOperationLock.refreshUncertainInProcess = false
    }

    private fun key(): SecretKey {
        val store = KeyStore.getInstance(ANDROID_KEY_STORE).apply { load(null) }
        (store.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
        val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, ANDROID_KEY_STORE)
        generator.init(
            KeyGenParameterSpec.Builder(
                KEY_ALIAS,
                KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT,
            ).setBlockModes(KeyProperties.BLOCK_MODE_GCM)
                .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
                .setKeySize(256)
                .setRandomizedEncryptionRequired(true)
                .build(),
        )
        return generator.generateKey()
    }

    private companion object {
        const val ANDROID_KEY_STORE = "AndroidKeyStore"
        const val KEY_ALIAS = "devicecontrol.device.credentials.v1"
        const val CREDENTIALS_KEY = "encrypted_credentials"
        const val REFRESH_UNCERTAIN_KEY = "refresh_uncertain"
        const val TRANSFORMATION = "AES/GCM/NoPadding"
        const val IV_BYTES = 12
        const val TAG_BITS = 128
    }
}

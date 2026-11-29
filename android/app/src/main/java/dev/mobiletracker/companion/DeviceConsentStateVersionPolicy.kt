package dev.mobiletracker.companion

/** Device-consent writes use the receipt state version, never the independent owner-grant version. */
internal object DeviceConsentStateVersionPolicy {
    fun expectedVersion(stateVersion: Long): Long? = stateVersion.takeIf { it >= 0L }
}

/** Serializes consent intent changes with async responses so stale grants cannot undo a revoke. */
internal class DeviceConsentRequestGeneration {
    private val lock = Any()
    private var current = 0L

    fun begin(onStarted: () -> Unit = {}): Long = synchronized(lock) {
        val generation = ++current
        onStarted()
        generation
    }

    fun isCurrent(generation: Long): Boolean = synchronized(lock) { current == generation }

    fun <T> ifCurrent(generation: Long, action: () -> T): T? = synchronized(lock) {
        if (current != generation) null else action()
    }
}

/** Tracks which asynchronous response owns the Activity's in-flight consent-report UI state. */
internal class DeviceConsentReportFlight {
    private var activeGeneration: Long? = null

    fun start(generation: Long) {
        activeGeneration = generation
    }

    fun isInFlight(): Boolean = activeGeneration != null

    fun finishIfActive(generation: Long): Boolean {
        if (activeGeneration != generation) return false
        activeGeneration = null
        return true
    }

    fun clear() {
        activeGeneration = null
    }
}

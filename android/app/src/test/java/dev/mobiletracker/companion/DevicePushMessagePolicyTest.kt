package dev.mobiletracker.companion

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class DevicePushMessagePolicyTest {
    @Test fun acceptsOnlyExplicitSyncCommandsWithRequestMarkerAndNoLocalPause() {
        assertTrue(DevicePushMessagePolicy.shouldSchedule("sync_now", "2026-11-28T10:00:00Z", false))
        assertFalse(DevicePushMessagePolicy.shouldSchedule("sync_now", null, false))
        assertFalse(DevicePushMessagePolicy.shouldSchedule("other", "2026-11-28T10:00:00Z", false))
        assertFalse(DevicePushMessagePolicy.shouldSchedule("sync_now", "2026-11-28T10:00:00Z", true))
    }

    @Test fun pushRegistrationRequiresCurrentNoticeAndAnActivePermissionMatchedCapability() {
        assertTrue(DevicePushRegistrationPolicy.allows(true, false, true, false))
        assertTrue(DevicePushRegistrationPolicy.allows(true, false, false, true))
        assertFalse(DevicePushRegistrationPolicy.allows(false, false, true, true))
        assertFalse(DevicePushRegistrationPolicy.allows(true, true, true, true))
        assertFalse(DevicePushRegistrationPolicy.allows(true, false, false, false))
    }
}

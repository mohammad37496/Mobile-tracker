package dev.mobiletracker.companion

import android.annotation.SuppressLint
import android.app.Activity
import android.app.AlertDialog
import android.content.Intent
import android.os.Bundle
import android.provider.Settings
import android.text.InputType
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.CheckBox
import android.widget.EditText
import android.widget.LinearLayout
import android.widget.ScrollView
import android.widget.Switch
import android.widget.TextView
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.util.UUID
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

class MainActivity : Activity() {
    private val io: ExecutorService = Executors.newSingleThreadExecutor()
    private val destroyed = AtomicBoolean(false)
    private lateinit var preferences: android.content.SharedPreferences
    private lateinit var pauseButton: Button
    private lateinit var passwordLoginButton: Button
    private lateinit var unlinkButton: Button
    private lateinit var syncButton: Button
    private lateinit var permissionCenterButton: Button
    private lateinit var privacyNoticeRetryButton: Button
    private lateinit var usernameInput: EditText
    private lateinit var passwordInput: EditText
    private lateinit var healthSwitch: Switch
    private lateinit var notificationButton: Button
    private lateinit var notificationAppsButton: Button
    private lateinit var notificationStatus: TextView
    private lateinit var profileStatus: TextView
    private lateinit var capabilityStatus: TextView
    private lateinit var activityStatus: TextView
    private lateinit var deviceStatus: TextView
    private var paused = true
    private var accountPaused = true
    private var rendering = false
    private var latestVersion = 0L
    private var ownerGrantEnabled = false
    private var deviceProfileActive = false
    private var deviceConsentEnabled = false
    private var deviceHealthOsPermissionState = "unknown"
    private var latestCapabilitiesBody: String? = null
    private var privacyNoticeVerified = false
    private var privacyNoticeCheckInFlight = false
    private val store by lazy { DeviceCredentialStore(this) }
    private val api: DeviceApiClient? by lazy {
        runCatching { DeviceApiClient(BuildConfig.API_BASE_URL) }.getOrNull()
    }
    private val session: DeviceSession? by lazy { api?.let { DeviceSession(it, store) } }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        preferences = getSharedPreferences("mobiletracker-settings", MODE_PRIVATE)
        FcmPushRegistration.initialize(this)
        paused = preferences.getBoolean("global_paused", true)
        val density = resources.displayMetrics.density
        fun dp(value: Int) = (value * density).toInt()
        fun label(value: String, size: Float, bold: Boolean = false) = TextView(this).apply {
            text = value
            textSize = size
            if (bold) setTypeface(typeface, android.graphics.Typeface.BOLD)
            gravity = Gravity.END
            textDirection = View.TEXT_DIRECTION_RTL
            setTextColor(android.graphics.Color.rgb(31, 41, 55))
        }
        fun field(hint: String, type: Int = InputType.TYPE_CLASS_TEXT) = EditText(this).apply {
            this.hint = hint
            inputType = type
            textDirection = View.TEXT_DIRECTION_LTR
            gravity = Gravity.START
            isSingleLine = true
        }
        fun params(bottom: Int = 8) = LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT,
        ).apply { setMargins(0, dp(4), 0, dp(bottom)) }

        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutDirection = View.LAYOUT_DIRECTION_RTL
            setPadding(dp(20), dp(24), dp(20), dp(24))
            setBackgroundColor(android.graphics.Color.rgb(248, 250, 252))
        }
        val scroll = ScrollView(this).apply { isFillViewport = true; addView(content) }
        content.addView(label("Mobile Tracker", 27f, true), params(4))
        content.addView(label("همراه امن دستگاه؛ اتصال مستقیم به سرور و کنترل رضایت", 15f), params(16))

        val connectionPanel = panel(dp(14))
        connectionPanel.addView(label("اتصال دستگاه", 18f, true), params(4))
        profileStatus = label("وضعیت اتصال هنوز بررسی نشده است.", 13f)
        connectionPanel.addView(profileStatus, params(8))
        deviceStatus = label("وضعیت این گوشی پس از دریافت مجوزها نمایش داده می‌شود.", 13f)
        connectionPanel.addView(deviceStatus, params(8))
        connectionPanel.addView(label("ورود مستقیم با حساب مالک", 15f, true), params(2))
        usernameInput = field("نام کاربری مالک", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_VISIBLE_PASSWORD)
        connectionPanel.addView(usernameInput, params(4))
        passwordInput = field("رمز عبور", InputType.TYPE_CLASS_TEXT or InputType.TYPE_TEXT_VARIATION_PASSWORD)
        connectionPanel.addView(passwordInput, params(4))
        passwordLoginButton = Button(this).apply {
            text = "ورود و اتصال این گوشی"
            setOnClickListener { confirmPasswordLogin() }
        }
        connectionPanel.addView(passwordLoginButton, params(8))
        privacyNoticeRetryButton = Button(this).apply {
            text = getString(R.string.privacy_notice_retry)
            visibility = View.GONE
            setOnClickListener { verifyCurrentPrivacyNoticeBeforeLogin() }
        }
        connectionPanel.addView(privacyNoticeRetryButton, params(4))
        connectionPanel.addView(label("هر گوشی با شناسه نصب مستقل ثبت می‌شود. رمز عبور فقط برای درخواست ورود استفاده می‌شود و در گوشی ذخیره نمی‌شود.", 12f), params(8))
        unlinkButton = Button(this).apply {
            text = "لغو اتصال این دستگاه"
            isEnabled = store.read() != null
            setOnClickListener { confirmUnlink() }
        }
        connectionPanel.addView(unlinkButton, params(0))
        content.addView(connectionPanel, params(16))

        val privacyPanel = panel(dp(14))
        privacyPanel.addView(label("حریم خصوصی و همگام‌سازی", 18f, true), params(4))
        activityStatus = label("همگام‌سازی فقط با مجوز مالک و رضایت این دستگاه انجام می‌شود.", 13f)
        privacyPanel.addView(activityStatus, params(8))
        pauseButton = Button(this).apply {
            setOnClickListener {
                paused = !paused
                if (paused) {
                    NotificationMetadataCaptureLock.withLock {
                        preferences.edit().putBoolean("global_paused", true).putLong("notification_gate_confirmed_at", 0L).apply()
                        NotificationMetadataStore(this@MainActivity).use { it.clear() }
                    }
                    cancelScheduledSync()
                } else {
                    preferences.edit().putBoolean("global_paused", false).apply()
                    refreshServerState()
                }
                updatePauseUi()
            }
        }
        privacyPanel.addView(pauseButton, params(6))
        syncButton = Button(this).apply {
            text = "همگام‌سازی دستی"
            setOnClickListener { manualSync() }
        }
        privacyPanel.addView(syncButton, params(0))
        content.addView(privacyPanel, params(16))

        val capabilitiesPanel = panel(dp(14))
        capabilitiesPanel.addView(label("قابلیت‌ها", 18f, true), params(8))
        permissionCenterButton = Button(this).apply {
            text = "مرکز مدیریت مجوزها"
            setOnClickListener { showPermissionCenter() }
        }
        capabilitiesPanel.addView(permissionCenterButton, params(8))
        capabilitiesPanel.addView(label("سلامت و وضعیت پایه دستگاه", 15f, true), params(2))
        capabilitiesPanel.addView(label("دامنه فعال این نسخه فقط سلامت پایه دستگاه و فراداده اعلان‌های برنامه‌هایی است که شما انتخاب می‌کنید. موقعیت مکانی، فهرست برنامه‌های نصب‌شده و فایل‌ها در این محصول غیرفعال‌اند و مجوز Android آن‌ها درخواست نمی‌شود.", 12f), params(4))
        capabilityStatus = label("وضعیت مجوز مالک و رضایت دستگاه از سرور دریافت نشده است.", 12f)
        capabilitiesPanel.addView(capabilityStatus, params(4))
        healthSwitch = Switch(this).apply {
            text = "رضایت این دستگاه برای سلامت پایه"
            textDirection = View.TEXT_DIRECTION_RTL
            setOnCheckedChangeListener { _, checked ->
                if (!rendering) onHealthConsentChanged(checked)
            }
        }
        capabilitiesPanel.addView(healthSwitch, params(0))
        capabilitiesPanel.addView(label("اعلان‌های انتخابی (فقط فراداده)", 15f, true), params(3))
        capabilitiesPanel.addView(label("فقط نام برنامه، دسته‌بندی، زمان، شناسه هش‌شده و وضعیت اعلان ثبت می‌شود. عنوان، متن، تصویر، اشخاص، رمز یک‌بارمصرف و محتوای پیام هرگز خوانده یا ارسال نمی‌شوند. تاریخچه از زمان فعال‌سازی شروع می‌شود.", 12f), params(5))
        notificationStatus = label("دسترسی اعلان هنوز راه‌اندازی نشده است.", 12f)
        capabilitiesPanel.addView(notificationStatus, params(5))
        notificationButton = Button(this).apply {
            text = "راه‌اندازی دسترسی اعلان‌ها"
            setOnClickListener { onNotificationAction() }
        }
        capabilitiesPanel.addView(notificationButton, params(0))
        notificationAppsButton = Button(this).apply {
            text = "انتخاب برنامه‌های مجاز روی این گوشی"
            setOnClickListener { showNotificationAppPicker() }
        }
        capabilitiesPanel.addView(notificationAppsButton, params(0))
        content.addView(capabilitiesPanel, params(8))
        setContentView(scroll)
        updatePauseUi()
        setPrivacyGateControlsEnabled(false)
        verifyCurrentPrivacyNoticeBeforeLogin()
    }

    override fun onResume() {
        super.onResume()
        if (::profileStatus.isInitialized) {
            verifyCurrentPrivacyNoticeBeforeLogin()
        }
    }

    // commit() is intentional: consent and activation intent must be durable before opening OS settings.
    @SuppressLint("ApplySharedPref")
    private fun onNotificationAction() {
        if (!privacyNoticeVerified) return
        val enabled = preferences.getBoolean("notification_feature_enabled", false)
        if (enabled) {
            AlertDialog.Builder(this).setTitle("توقف دریافت اعلان‌ها")
                .setMessage("رضایت این دستگاه لغو می‌شود و صف محلی اعلان‌های ارسال‌نشده پاک خواهد شد. تاریخچه قبلی سرور از پنل مالک قابل حذف است.")
                .setNegativeButton("بازگشت", null)
                .setPositiveButton("توقف و لغو رضایت") { _, _ ->
                    NotificationMetadataCaptureLock.withLock {
                        val withdrawn = NotificationConsentPolicy.afterExplicitWithdrawal()
                        preferences.edit().putBoolean("notification_consent_accepted", withdrawn.consentAccepted)
                            .putBoolean("notification_feature_enabled", withdrawn.featureEnabled)
                            .putBoolean("notification_activation_requested", withdrawn.activationRequested)
                            .putLong("notification_gate_confirmed_at", 0L).apply()
                        NotificationMetadataStore(this).use { it.clear() }
                    }
                    reportNotificationConsent(false, if (NotificationAccessState.isGranted(this)) "granted" else "denied")
                }.show()
            return
        }
        if (preferences.getStringSet("notification_user_allowed_packages", emptySet()).isNullOrEmpty()) {
            showStatus("ابتدا برنامه‌هایی را که اجازه دریافت فراداده اعلان دارند انتخاب کنید.")
            showNotificationAppPicker()
            return
        }
        val openSettings = {
            preferences.edit().putBoolean("notification_activation_requested", true).commit()
            runCatching { startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) }
                .onFailure { showStatus("صفحه تنظیمات دسترسی اعلان در این نسخه اندروید باز نشد؛ از تنظیمات برنامه آن را فعال کنید.") }
        }
        if (preferences.getBoolean("notification_consent_accepted", false)) {
            openSettings()
            return
        }
        AlertDialog.Builder(this).setTitle("رضایت آگاهانه برای فراداده اعلان‌ها")
            .setMessage("با فعال‌سازی، فقط اعلان‌های برنامه‌هایی که مالک در پنل انتخاب کرده است ثبت می‌شوند: نام بسته و نام نمایشی برنامه، زمان، دسته‌بندی، شناسه هش‌شده و وضعیت حذف. متن و عنوان پیام، اشخاص، تصویر، محتوای اعلان و رمزهای ورود خوانده یا منتقل نمی‌شوند. تاریخچه از زمان فعال‌سازی آغاز می‌شود و حداکثر ۳۰ روز نگهداری خواهد شد. می‌توانید هر زمان دریافت را متوقف یا رضایت را لغو کنید.")
            .setNegativeButton("انصراف", null)
            .setPositiveButton("می‌پذیرم و ادامه می‌دهم") { _, _ ->
                preferences.edit().putBoolean("notification_consent_accepted", true).commit()
                openSettings()
            }.show()
    }

    private fun showNotificationAppPicker() {
        if (!privacyNoticeVerified) return
        val launchIntent = Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER)
        val activities = runCatching { packageManager.queryIntentActivities(launchIntent, 0) }.getOrDefault(emptyList())
        val apps = activities.mapNotNull { resolve ->
            val info = resolve.activityInfo?.applicationInfo ?: return@mapNotNull null
            if (info.packageName == packageName) return@mapNotNull null
            val label = runCatching { packageManager.getApplicationLabel(info).toString() }.getOrDefault(info.packageName)
            info.packageName to NotificationMetadataPolicy.safeAppLabel(label)
        }.distinctBy { it.first }.sortedBy { it.second.lowercase() }
        if (apps.isEmpty()) {
            showStatus("فهرست برنامه‌های قابل‌مشاهده در Android در دسترس نیست.")
            return
        }
        val selected = preferences.getStringSet("notification_user_allowed_packages", emptySet())?.toMutableSet().orEmpty().toMutableSet()
        val labels = apps.map { "${it.second} (${it.first})" }.toTypedArray()
        val checked = BooleanArray(apps.size) { apps[it].first in selected }
        AlertDialog.Builder(this)
            .setTitle(getString(R.string.notification_picker_title))
            .setMessage(getString(R.string.notification_picker_message))
            .setMultiChoiceItems(labels, checked) { _, which, isChecked ->
                if (isChecked) selected.add(apps[which].first) else selected.remove(apps[which].first)
            }
            .setNegativeButton(getString(R.string.common_cancel), null)
            .setNeutralButton(getString(R.string.notification_add_package), null)
            .setPositiveButton(getString(R.string.notification_save_selection)) { _, _ ->
                persistNotificationSelection(selected)
            }
            .create().also { dialog ->
                dialog.setOnShowListener {
                    dialog.getButton(AlertDialog.BUTTON_NEUTRAL).setOnClickListener { promptNotificationPackageName(selected) }
                }
            }.show()
    }

    private fun persistNotificationSelection(selected: Set<String>) {
        if (!privacyNoticeVerified) return
        if (selected.size > NotificationMetadataPolicy.MAX_SELECTED_PACKAGES) {
            showStatus("حداکثر ${NotificationMetadataPolicy.MAX_SELECTED_PACKAGES} برنامه قابل انتخاب است.")
            return
        }
        val saved = NotificationMetadataCaptureLock.withLock {
            val committed = preferences.edit().putStringSet("notification_user_allowed_packages", selected.toSet()).commit()
            if (committed) NotificationMetadataStore(this).use { it.discardNotAllowed(selected) }
            committed
        }
        if (saved) {
            showStatus("انتخاب برنامه‌ها ذخیره شد؛ فقط اشتراک برنامه‌های انتخابی با فهرست مجاز مالک ثبت می‌شود.")
            if (::notificationStatus.isInitialized) notificationStatus.text = getString(R.string.notification_selected_count, selected.size)
        } else showStatus("ذخیره انتخاب برنامه‌ها ناموفق بود؛ دوباره تلاش کنید.")
    }

    private fun promptNotificationPackageName(selected: MutableSet<String>) {
        val input = EditText(this).apply {
            hint = getString(R.string.notification_package_hint)
            textDirection = android.view.View.TEXT_DIRECTION_LTR
            setSingleLine(true)
        }
        AlertDialog.Builder(this).setTitle(getString(R.string.notification_add_package_title))
            .setMessage(getString(R.string.notification_add_package_message))
            .setView(input)
            .setNegativeButton(getString(R.string.common_cancel), null)
            .setPositiveButton(getString(R.string.notification_add_package_action)) { _, _ ->
                val value = input.text.toString().trim()
                if (!NotificationMetadataPolicy.isValidPackageName(value)) {
                    showStatus("شناسه بسته معتبر نیست؛ مانند com.example.messaging وارد کنید.")
                } else if (selected.size >= NotificationMetadataPolicy.MAX_SELECTED_PACKAGES && value !in selected) {
                    showStatus("حداکثر ${NotificationMetadataPolicy.MAX_SELECTED_PACKAGES} برنامه قابل انتخاب است.")
                } else {
                    selected.add(value)
                    persistNotificationSelection(selected)
                }
            }
            .show()
    }

    private fun showPermissionCenter() {
        if (!privacyNoticeVerified) return
        val selectedCount = preferences.getStringSet("notification_user_allowed_packages", emptySet())?.size ?: 0
        val notificationState = when {
            !NotificationAccessState.isGranted(this) -> getString(R.string.permission_notification_not_granted)
            !preferences.getBoolean("notification_consent_accepted", false) || !preferences.getBoolean("notification_feature_enabled", false) -> getString(R.string.permission_notification_consent_off)
            selectedCount == 0 -> getString(R.string.permission_notification_no_apps)
            else -> getString(R.string.permission_notification_apps_selected, selectedCount)
        }
        val healthState = when {
            !deviceProfileActive -> getString(R.string.permission_health_not_connected)
            !ownerGrantEnabled -> getString(R.string.permission_health_owner_grant_off)
            !deviceConsentEnabled -> getString(R.string.permission_health_device_consent_off)
            accountPaused || paused -> getString(R.string.permission_health_paused)
            else -> getString(R.string.permission_health_enabled)
        }
        val noticeState = if (DevicePrivacyNoticePolicy.canCollect(
                preferences.getString("privacy_notice_version", null),
                preferences.getString("privacy_notice_required_version", null),
                preferences.getString("privacy_notice_server_version", null),
            )) getString(R.string.permission_notice_current)
            else getString(R.string.permission_notice_required)
        AlertDialog.Builder(this)
            .setTitle(getString(R.string.permission_center_title))
            .setMessage(getString(R.string.permission_center_summary, noticeState, healthState, notificationState))
            .setPositiveButton(getString(R.string.permission_select_notification_apps)) { _, _ -> showNotificationAppPicker() }
            .setNeutralButton(getString(R.string.permission_android_notification_access)) { _, _ ->
                runCatching { startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) }
                    .onFailure { showStatus("صفحه تنظیمات دسترسی اعلان در این نسخه اندروید باز نشد.") }
            }
            .setNegativeButton(getString(R.string.common_close), null)
            .show()
    }

    private fun setPrivacyGateControlsEnabled(enabled: Boolean) {
        val allowed = enabled && privacyNoticeVerified &&
            preferences.getString("privacy_notice_version", null) == DevicePrivacyNoticePolicy.VERSION
        usernameInput.isEnabled = allowed
        passwordInput.isEnabled = allowed
        passwordLoginButton.isEnabled = allowed
        unlinkButton.isEnabled = allowed && store.read() != null
        pauseButton.isEnabled = allowed && !accountPaused
        syncButton.isEnabled = allowed && !paused && !accountPaused && deviceProfileActive && ownerGrantEnabled && deviceConsentEnabled
        permissionCenterButton.isEnabled = allowed
        healthSwitch.isEnabled = allowed && (!paused && !accountPaused || deviceConsentEnabled)
        notificationButton.isEnabled = allowed && (!paused && !accountPaused || preferences.getBoolean("notification_feature_enabled", false))
        notificationAppsButton.isEnabled = allowed
        privacyNoticeRetryButton.visibility = if (allowed) View.GONE else View.VISIBLE
        privacyNoticeRetryButton.isEnabled = !privacyNoticeCheckInFlight
    }

    /** Verify the server's current notice version before enabling any sign-in or collection control. */
    private fun verifyCurrentPrivacyNoticeBeforeLogin() {
        if (!::profileStatus.isInitialized || privacyNoticeCheckInFlight) return
        privacyNoticeCheckInFlight = true
        privacyNoticeVerified = false
        setPrivacyGateControlsEnabled(false)
        profileStatus.text = "در حال بررسی نسخه جاری اطلاعیه حریم خصوصی از سرور…"
        io.execute {
            val result = runCatching {
                val client = api ?: error("server_not_configured")
                val response = client.readPublicPrivacyNotice()
                check(response.status == 200) { "privacy_notice_check_${response.status}" }
                val required = JSONObject(response.body).optString("requiredVersion")
                check(required.matches(Regex("[A-Za-z0-9._-]{1,32}"))) { "privacy_notice_version_invalid" }
                required
            }
            postToUi {
                privacyNoticeCheckInFlight = false
                if (result.isSuccess) {
                    val requiredVersion = result.getOrThrow()
                    preferences.edit()
                        .putString("privacy_notice_required_version", requiredVersion)
                        .remove("privacy_notice_server_version")
                        .apply()
                    privacyNoticeVerified = requiredVersion == DevicePrivacyNoticePolicy.VERSION
                    if (!privacyNoticeVerified) {
                        profileStatus.text = "نسخه برنامه برای اطلاعیه جاری قدیمی است؛ ورود تا به‌روزرسانی متوقف شد."
                        setPrivacyGateControlsEnabled(false)
                        showPrivacyNoticeIfRequired(requiredVersion)
                    } else {
                        showPrivacyNoticeIfRequired(requiredVersion)
                        val accepted = preferences.getString("privacy_notice_version", null) == requiredVersion
                        setPrivacyGateControlsEnabled(accepted)
                        if (accepted) {
                            updatePauseUi()
                            setPrivacyGateControlsEnabled(true)
                            reconcileNotificationPermission()
                            refreshServerState()
                        } else profileStatus.text = "برای ادامه، اطلاعیه حریم خصوصی نسخه جاری را بخوانید و صریحاً بپذیرید."
                    }
                } else {
                    val reason = result.exceptionOrNull()?.message
                    profileStatus.text = when {
                        reason == "server_not_configured" -> "نشانی HTTPS سرور تنظیم نشده است؛ ورود غیرفعال است."
                        reason?.startsWith("privacy_notice_check_") == true -> "سرور نسخه جاری اطلاعیه را تأیید نکرد؛ ورود متوقف است."
                    else -> "بررسی اطلاعیه حریم خصوصی ناموفق بود؛ برای تلاش دوباره دکمه تلاش دوباره را بزنید."
                    }
                    setPrivacyGateControlsEnabled(false)
                    privacyNoticeRetryButton.isEnabled = true
                    privacyNoticeRetryButton.visibility = View.VISIBLE
                }
            }
        }
    }

    /** A versioned, explicit notice gate shown before the app's sign-in and device controls. */
    private fun showPrivacyNoticeIfRequired(requiredVersion: String = DevicePrivacyNoticePolicy.VERSION) {
        if (requiredVersion != DevicePrivacyNoticePolicy.VERSION) {
            privacyNoticeVerified = false
            setPrivacyGateControlsEnabled(false)
            AlertDialog.Builder(this)
                .setTitle(getString(R.string.privacy_notice_update_required_title))
                .setMessage(getString(R.string.privacy_notice_update_required_body, requiredVersion, DevicePrivacyNoticePolicy.VERSION))
                .setCancelable(false)
                .setPositiveButton(getString(R.string.privacy_notice_close_app)) { _, _ -> finish() }
                .show()
            return
        }
        if (preferences.getString("privacy_notice_version", null) == requiredVersion) return
        val acceptance = CheckBox(this).apply {
            text = getString(R.string.privacy_notice_acceptance)
            textSize = 14f
            setPadding(24, 12, 24, 12)
        }
        val message = getString(R.string.privacy_notice_body, requiredVersion)
        val dialog = AlertDialog.Builder(this)
            .setTitle(getString(R.string.privacy_notice_title))
            .setMessage(message)
            .setView(acceptance)
            .setCancelable(false)
            .setNegativeButton(getString(R.string.privacy_notice_decline_exit)) { _, _ -> finish() }
            .setPositiveButton(getString(R.string.privacy_notice_accept_continue), null)
            .create()
        dialog.setOnShowListener {
            dialog.window?.setLayout(WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT)
            val accept = dialog.getButton(AlertDialog.BUTTON_POSITIVE)
            accept.isEnabled = false
            acceptance.setOnCheckedChangeListener { _, checked -> accept.isEnabled = checked }
            accept.setOnClickListener {
                val acceptedAt = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'")
                    .withZone(ZoneOffset.UTC).format(Instant.ofEpochMilli(System.currentTimeMillis()))
                val saved = preferences.edit()
                    .putString("privacy_notice_version", requiredVersion)
                    .putString("privacy_notice_required_version", requiredVersion)
                    .putString("privacy_notice_accepted_at", acceptedAt)
                    .remove("privacy_notice_server_version")
                    .commit()
                if (!saved) {
                    showStatus(getString(R.string.privacy_notice_acceptance_save_error))
                    return@setOnClickListener
                }
                dialog.dismiss()
                privacyNoticeVerified = true
                setPrivacyGateControlsEnabled(true)
                updatePauseUi()
                refreshServerState()
            }
        }
        dialog.show()
    }

    private fun reconcileNotificationPermission() {
        val granted = NotificationAccessState.isGranted(this)
        val enabled = preferences.getBoolean("notification_feature_enabled", false)
        if (!granted && enabled) {
            NotificationMetadataCaptureLock.withLock {
                preferences.edit().putBoolean("notification_feature_enabled", false)
                    .putBoolean("notification_activation_requested", false)
                    .putLong("notification_gate_confirmed_at", 0L).apply()
                NotificationMetadataStore(this).use { it.clear() }
            }
            reportNotificationConsent(false, "denied")
        } else if (granted && preferences.getBoolean("notification_consent_accepted", false) &&
            preferences.getBoolean("notification_activation_requested", false) && !enabled) {
            reportNotificationConsent(true, "granted")
        }
        if (::notificationStatus.isInitialized) {
            notificationStatus.text = when {
                !granted -> "دسترسی ویژه اندروید فعال نیست؛ برای فعال‌سازی فقط یک‌بار وارد تنظیمات شوید."
                enabled -> "دسترسی فعال است؛ فقط برنامه‌های انتخاب‌شده و فراداده غیرمحتوایی دریافت می‌شوند."
                preferences.getBoolean("notification_activation_requested", false) -> "دسترسی اندروید فعال است؛ در انتظار تأیید مجوز مالک و ثبت رضایت در سرور."
                else -> "دسترسی اندروید فعال است، اما دریافت اعلان‌ها هنوز با رضایت شما شروع نشده است."
            }
            notificationButton.text = if (enabled) "توقف و لغو رضایت اعلان‌ها" else if (granted) "فعال‌سازی دریافت اعلان‌های مجاز" else "راه‌اندازی دسترسی اعلان‌ها"
        }
    }

    private fun reportNotificationConsent(enabled: Boolean, permissionState: String) {
        val client = api ?: return
        val credentials = runCatching { session?.credentials() }.getOrNull() ?: return
        io.execute {
            val response = runCatching {
                val caps = client.readCapabilities(credentials.accessToken)
                check(caps.status == 200)
                val root = JSONObject(caps.body)
                check(!root.optBoolean("accountPaused", true))
                val state = findCapabilityState(caps.body, "selected_notification_metadata")
                if (enabled) check(state.optBoolean("ownerGrantEnabled", false))
                val consentVersion = root.optString("acceptedNotificationConsentVersion")
                check(consentVersion == "notification-metadata-v1")
                client.reportCapabilities(credentials.accessToken, "selected_notification_metadata", enabled,
                    state.optLong("version", -1L), consentVersion, permissionState, Instant.now().toString())
            }.getOrNull()
            postToUi {
                if (response?.status == 200) {
                    preferences.edit().putBoolean("notification_feature_enabled", enabled)
                        .putBoolean("notification_activation_requested", enabled)
                        .putLong("notification_gate_confirmed_at", 0L).apply()
                    if (!enabled) clearPendingNotificationMetadata()
                    showStatus(if (enabled) "رضایت اعلان‌های انتخابی در سرور ثبت شد." else "رضایت اعلان‌ها لغو شد.")
                    refreshServerState()
                } else {
                    showStatus(if (enabled) "فعال‌سازی کامل نشد؛ مجوز مالک در پنل باید فعال باشد. هیچ اعلانی ارسال نشد." else "لغو رضایت در سرور تأیید نشد؛ وضعیت سرور دوباره بررسی شود.")
                }
                reconcileNotificationPermission()
            }
        }
    }

    private fun panel(padding: Int) = LinearLayout(this).apply {
        orientation = LinearLayout.VERTICAL
        setPadding(padding, padding, padding, padding)
        setBackgroundColor(android.graphics.Color.WHITE)
    }

    private fun confirmPasswordLogin() {
        if (!privacyNoticeVerified || preferences.getString("privacy_notice_version", null) != DevicePrivacyNoticePolicy.VERSION) {
            showStatus("ابتدا نسخه جاری اطلاعیه حریم خصوصی را از سرور بررسی و بپذیرید.")
            return
        }
        val username = usernameInput.text.toString()
        val password = passwordInput.text.toString()
        if (!DevicePasswordLoginInputPolicy.isValid(username, password)) {
            showStatus("نام کاربری یا رمز عبور معتبر نیست.")
            return
        }
        AlertDialog.Builder(this)
            .setTitle("ورود و اتصال این گوشی")
            .setMessage("این گوشی پس از پذیرش اطلاعیه حریم خصوصی با حساب مالک ثبت می‌شود. فقط مشخصات پایه برای ثبت دستگاه ارسال می‌شود؛ هر قابلیت دیگر به رضایت مستقل این گوشی، مجوز Android در صورت نیاز و مجوز جداگانه مالک وابسته است.")
            .setNegativeButton("بازگشت") { _, _ -> passwordInput.text.clear() }
            .setPositiveButton("ورود و اتصال") { _, _ -> loginWithPassword(username, password) }
            .setOnCancelListener { passwordInput.text.clear() }
            .show()
    }

    private fun loginWithPassword(username: String, suppliedPassword: String) {
        if (!privacyNoticeVerified || preferences.getString("privacy_notice_version", null) != DevicePrivacyNoticePolicy.VERSION) {
            passwordInput.text.clear()
            showStatus("ورود تا تأیید اطلاعیه جاری متوقف است.")
            return
        }
        val client = api ?: run {
            passwordInput.text.clear()
            showStatus("نشانی HTTPS سرور تنظیم نشده است؛ ورود متوقف شد.")
            return
        }
        passwordInput.text.clear()
        // Stop periodic work while the server may replace this installation's credential family.
        cancelScheduledSync()
        io.execute {
            var password = suppliedPassword
            val result = try {
                runCatching {
                    val installId = preferences.getString("installation_id", null) ?: UUID.randomUUID().toString().also {
                        check(preferences.edit().putString("installation_id", it).commit())
                    }
                    val info = DeviceInfoReader.read(this)
                    val manufacturer = info.optString("manufacturer", "unknown")
                    val model = info.optString("model", "unknown")
        val label = listOf(manufacturer, model).distinct().joinToString(" ").take(80).ifBlank { "دستگاه Android" }
                    val noticeVersion = preferences.getString("privacy_notice_version", null) ?: error("privacy_notice_required")
                    val noticeAcceptedAt = preferences.getString("privacy_notice_accepted_at", null) ?: error("privacy_notice_required")
                    client.loginDevice(username, password, installId, info, label, noticeVersion, noticeAcceptedAt)
                }
            } finally {
                password = ""
            }
            val response = result.getOrNull()
            val saved = response?.let { session?.saveDeviceCredentials(it) == true && it.status == 201 } == true
            postToUi {
                if (saved) {
                    unlinkButton.isEnabled = true
                    showStatus("ورود موفق بود؛ اعتبارنامه اختصاصی این دستگاه به‌صورت رمز‌شده ذخیره شد.")
                    refreshServerState()
                } else {
                    val requiredNoticeVersion = response?.let { runCatching { JSONObject(it.body).optString("requiredVersion") }.getOrNull() }
                    if (response?.status == 409 && !requiredNoticeVersion.isNullOrBlank()) {
                        showPrivacyNoticeIfRequired(requiredNoticeVersion)
                    }
                    showStatus(when (response?.status) {
                        401 -> "نام کاربری یا رمز عبور نادرست است، یا حساب مالک فعال نیست."
                        429 -> "تعداد تلاش‌های ورود زیاد است؛ کمی بعد دوباره تلاش کنید."
                        422 -> "مشخصات دستگاه برای ثبت اتصال معتبر نیست."
                        503 -> "ورود مستقیم فعلاً در سرور پیکربندی نشده است."
                        else -> "ورود ناموفق بود؛ اتصال قبلی این گوشی حفظ شد."
                    })
                    refreshServerState()
                }
            }
        }
    }

    private fun confirmUnlink() {
        AlertDialog.Builder(this)
            .setTitle("لغو اتصال این دستگاه")
            .setMessage("این دستگاه از حساب سازمان جدا و اعتبارنامه‌های ذخیره‌شده در این گوشی پاک می‌شوند. برای اتصال دوباره با حساب مجاز سازمان وارد شوید.")
            .setNegativeButton("بازگشت", null)
            .setPositiveButton("لغو اتصال") { _, _ -> unlinkDevice() }
            .show()
    }

    private fun unlinkDevice() {
        val client = api ?: run { showStatus("نشانی سرور تنظیم نشده است؛ اتصال حفظ شد. برای تلاش دوباره نشانی سرور را تنظیم کنید."); return }
        unlinkButton.isEnabled = false
        io.execute {
            val result = runCatching {
                val credentials = session?.credentials() ?: error("device_not_enrolled")
                client.unlink(credentials.accessToken)
            }
            val response = result.getOrNull()
            val serverUnlinked = response?.let { DeviceUnlinkPolicy.shouldClearLocalCredentials(it.status) } == true
            val localCredentialsCleared = serverUnlinked && runCatching { session?.revokeLocal(); true }.getOrDefault(false)
            postToUi {
                unlinkButton.isEnabled = !serverUnlinked && store.read() != null
                if (serverUnlinked) {
                    cancelScheduledSync()
                    accountPaused = true
                    ownerGrantEnabled = false
                    deviceProfileActive = false
                    deviceConsentEnabled = false
                    deviceHealthOsPermissionState = "unknown"
                    latestVersion = 0L
                    renderHealthConsent(false)
                    refreshDeviceStatus()
                    profileStatus.text = "اتصال این دستگاه لغو شد؛ برای اتصال دوباره با حساب مجاز سازمان وارد شوید."
                    capabilityStatus.text = "دستگاه متصل نیست؛ هیچ داده‌ای خوانده یا ارسال نمی‌شود."
                    showStatus(if (localCredentialsCleared) "اتصال دستگاه با موفقیت لغو و اعتبارنامه‌های محلی پاک شدند." else "سرور اتصال را لغو کرد و همگام‌سازی متوقف شد، اما پاک‌سازی اعتبارنامه محلی کامل نشد؛ برنامه را ببندید و دوباره باز کنید.")
                } else {
                    // A failed/ambiguous unlink must never destroy the only credentials that
                    // could let the user retry or inspect the server-side device state.
                    showStatus(when {
                        result.exceptionOrNull()?.message == "device_not_enrolled" && store.read() == null -> "اعتبارنامه دستگاه در دسترس نیست؛ اتصال محلی تغییر نکرد."
                        result.exceptionOrNull()?.message == "device_not_enrolled" -> "دریافت نشست دستگاه ممکن نشد؛ اعتبارنامه‌های ذخیره‌شده حفظ شدند. دوباره تلاش کنید."
                        response?.status == 429 -> "سرور موقتاً درخواست را محدود کرد؛ اعتبارنامه‌ها حفظ شدند. دوباره تلاش کنید."
                        result.isFailure -> "ارتباط با سرور برقرار نشد؛ اتصال و اعتبارنامه‌ها حفظ شدند. برای تلاش دوباره دکمه را بزنید."
                        else -> "سرور لغو اتصال را تأیید نکرد (HTTP ${response?.status ?: "نامشخص"})؛ اعتبارنامه‌ها حفظ شدند. دوباره تلاش کنید."
                    })
                }
            }
        }
    }

    private fun onHealthConsentChanged(enabled: Boolean) {
        if (!privacyNoticeVerified || preferences.getString("privacy_notice_version", null) != DevicePrivacyNoticePolicy.VERSION) {
            rendering = true
            healthSwitch.isChecked = deviceConsentEnabled
            rendering = false
            return
        }
        if (enabled) {
            if (paused) { renderHealthConsent(false); showStatus("ابتدا مکث همگام‌سازی این دستگاه را بردارید."); return }
            if (accountPaused) { renderHealthConsent(false); showStatus("مکث سراسری حساب فعال است؛ ابتدا مالک باید جمع‌آوری را از پنل ادامه دهد."); return }
            AlertDialog.Builder(this)
                .setTitle("رضایت سلامت پایه دستگاه")
                .setMessage("فقط سازنده، مدل، نسخه Android و برنامه، درصد باتری و وضعیت شارژ خوانده و در صورت فعال بودن مجوز مالک ارسال می‌شود. هیچ داده‌ای پیش از فعال بودن هر دو مجوز خوانده یا ارسال نمی‌شود.")
                .setNegativeButton("انصراف") { _, _ -> renderHealthConsent(false) }
                .setPositiveButton("ثبت رضایت") { _, _ -> updateHealthConsent(true, Instant.now().toString()) }
                .setOnCancelListener { renderHealthConsent(false) }
                .show()
        } else {
            updateHealthConsent(false, Instant.now().toString())
        }
    }

    private fun updateHealthConsent(enabled: Boolean, actionAt: String) {
        val client = api ?: run { renderHealthConsent(deviceConsentEnabled)
showStatus("نشانی سرور تنظیم نشده است."); return }
        val credentials = runCatching { session?.credentials() }.getOrNull()
        if (credentials == null) { renderHealthConsent(deviceConsentEnabled)
showStatus("ابتدا دستگاه را به سرور متصل کنید."); return }
        healthSwitch.isEnabled = false
        io.execute {
            val outcome = runCatching {
                val stateResponse = client.readCapabilities(credentials.accessToken)
                check(stateResponse.status == 200) { "state_unavailable" }
                val responseState = JSONObject(stateResponse.body)
                check(responseState.has("accountPaused")) { "state_unavailable" }
                if (enabled && responseState.optBoolean("accountPaused", true)) error("account_collection_paused")
                val acceptedConsentVersion = DeviceConsentVersionPolicy.acceptedVersion(
                    responseState.opt("acceptedConsentVersion") as? String,
                ) ?: error("consent_version_unavailable")
                val state = findHealthState(stateResponse.body)
                client.reportCapabilities(
                    credentials.accessToken, "device_health", enabled,
                    state.optLong("version", -1L), acceptedConsentVersion, "not_required", actionAt,
                )
            }
            postToUi {
                healthSwitch.isEnabled = true
                val response = outcome.getOrNull()
                if (response?.status == 200) {
                    showStatus(if (enabled) "رضایت دستگاه در سرور ثبت شد." else "رضایت دستگاه در سرور لغو شد.")
                    refreshServerState()
                } else {
                    renderHealthConsent(deviceConsentEnabled)
                    showStatus(when {
                        outcome.exceptionOrNull()?.message == "consent_version_unavailable" -> "نسخه معتبر رضایت از سرور دریافت نشد؛ تغییر رضایت انجام نشد."
                        outcome.exceptionOrNull()?.message == "owner_grant_missing" -> "مجوز مالک برای سلامت دستگاه هنوز فعال نشده است."
                        response?.status == 409 -> "وضعیت مجوز تغییر کرده؛ دوباره همگام‌سازی کنید."
                        response?.status == 403 -> "سرور مجوز مالک را نپذیرفت؛ جمع‌آوری فعال نشد."
                        else -> "ثبت تغییر رضایت در سرور ناموفق بود؛ وضعیت قبلی حفظ شد."
                    })
                }
            }
        }
    }

    private fun refreshServerState() {
        if (!privacyNoticeVerified || preferences.getString("privacy_notice_version", null) != DevicePrivacyNoticePolicy.VERSION) {
            cancelScheduledSync()
            return
        }
        val client = api ?: run {
            accountPaused = true
            deviceProfileActive = false
            ownerGrantEnabled = false
            deviceConsentEnabled = false
            deviceHealthOsPermissionState = "unknown"
            cancelScheduledSync()
            profileStatus.text = getString(R.string.server_not_configured)
            refreshDeviceStatus()
            updatePauseUi()
            return
        }
        io.execute {
            val result = runCatching {
                val credentials = session?.credentials() ?: return@runCatching null
                val notice = client.readPrivacyNotice(credentials.accessToken)
                if (notice.status != 200) return@runCatching null
                val noticeJson = JSONObject(notice.body)
                val requiredNoticeVersion = noticeJson.optString("requiredVersion")
                if (requiredNoticeVersion.isBlank() || !preferences.edit().putString("privacy_notice_required_version", requiredNoticeVersion).commit()) return@runCatching null
                val localNoticeVersion = preferences.getString("privacy_notice_version", null)
                if (requiredNoticeVersion.isBlank() || localNoticeVersion != requiredNoticeVersion) {
                    postToUi { showPrivacyNoticeIfRequired(requiredNoticeVersion.ifBlank { DevicePrivacyNoticePolicy.VERSION }) }
                    return@runCatching null
                }
                val acceptedAt = preferences.getString("privacy_notice_accepted_at", null) ?: return@runCatching null
                if (noticeJson.optString("acceptedVersion") != requiredNoticeVersion) {
                    val receipt = client.acceptPrivacyNotice(credentials.accessToken, requiredNoticeVersion, acceptedAt)
                    if (receipt.status != 200) return@runCatching null
                }
                if (!preferences.edit().putString("privacy_notice_server_version", requiredNoticeVersion).commit()) return@runCatching null
                val profile = client.deviceProfile(credentials.accessToken)
                val caps = client.readCapabilities(credentials.accessToken)
                if (profile.status != 200 || caps.status != 200) return@runCatching null
                val capsJson = JSONObject(caps.body)
                if (!capsJson.has("accountPaused")) return@runCatching null
                if (preferences.getBoolean("notification_consent_accepted", false)) {
                    val apps = client.notificationApps(credentials.accessToken)
                    if (apps.status == 200) {
                        val packages = JSONObject(apps.body).optJSONArray("packages")
                        val values = mutableSetOf<String>()
                        if (packages != null) for (index in 0 until packages.length()) packages.optString(index).takeIf { it.isNotBlank() }?.let(values::add)
                        preferences.edit().putStringSet("notification_allowed_packages", values).apply()
                    }
                }
                Triple(JSONObject(profile.body), caps.body, credentials.deviceId)
            }.getOrNull()
            postToUi {
                if (result == null) {
                    latestCapabilitiesBody = null
                    preferences.edit().putLong("notification_gate_confirmed_at", 0L).apply()
                    clearPendingNotificationMetadata()
                    accountPaused = true
                    unlinkButton.isEnabled = store.read() != null
                    ownerGrantEnabled = false
                    deviceConsentEnabled = false
                    deviceProfileActive = false
                    deviceHealthOsPermissionState = "unknown"
                    renderHealthConsent(false)
                    if (DeviceHealthRefreshFailurePolicy.shouldCancelScheduledSync(
                            hasCredentials = store.read() != null,
                            refreshUncertain = store.isRefreshUncertain(),
                        )) cancelScheduledSync()
                    profileStatus.text = when {
                        store.read() == null -> "این دستگاه هنوز متصل نیست."
                        preferences.getString("privacy_notice_version", null) != DevicePrivacyNoticePolicy.VERSION -> "برای ادامه، نسخه جدید اطلاعیه حریم خصوصی را بخوانید و بپذیرید."
                        store.isRefreshUncertain() -> "چرخش اعتبارنامه نامطمئن بود؛ برای ادامه، با نام کاربری و رمز عبور دوباره وارد شوید."
                        else -> "دریافت وضعیت از سرور ناموفق بود؛ همگام‌سازی متوقف است."
                    }
                    refreshDeviceStatus()
                    updatePauseUi()
                    return@postToUi
                }
                val (profile, capsBody, _) = result
                latestCapabilitiesBody = capsBody
                FcmPushRegistration.refreshAndRegister(this)
                accountPaused = JSONObject(capsBody).optBoolean("accountPaused", true)
                if (accountPaused) {
                    NotificationMetadataCaptureLock.withLock {
                        preferences.edit().putBoolean("notification_account_paused", true).putLong("notification_gate_confirmed_at", 0L).apply()
                        NotificationMetadataStore(this).use { it.clear() }
                    }
                } else preferences.edit().putBoolean("notification_account_paused", false).apply()
                unlinkButton.isEnabled = store.read() != null
                deviceProfileActive = profile.optString("status") == "active"
                profileStatus.text = getString(R.string.device_profile_status, profile.optString("label", "بدون نام"), profile.optString("id"), localizedDeviceStatus(profile.optString("status")))
                val state = runCatching { findHealthState(capsBody) }.getOrNull()
                if (state == null) {
                    ownerGrantEnabled = false; deviceConsentEnabled = false; latestVersion = 0L; deviceHealthOsPermissionState = "unknown"
                    capabilityStatus.text = "وضعیت سلامت در سرور موجود نیست؛ جمع‌آوری غیرفعال است."
                } else {
                    ownerGrantEnabled = state.optBoolean("ownerGrantEnabled", false)
                    deviceConsentEnabled = state.optBoolean("enabled", false) && state.optString("state") == "enabled"
                    deviceHealthOsPermissionState = state.optString("osPermissionState", "unknown")
                    latestVersion = state.optLong("version", 0L)
                    capabilityStatus.text = getString(R.string.device_capability_status, getString(if (ownerGrantEnabled) R.string.status_enabled else R.string.status_disabled), getString(if (deviceConsentEnabled) R.string.status_enabled else R.string.status_disabled), localizedCapabilityState(state.optString("state")))
                }
                refreshDeviceStatus()
                renderHealthConsent(deviceConsentEnabled)
                val notificationState = runCatching { findCapabilityState(capsBody, "selected_notification_metadata") }.getOrNull()
                val notificationReady = !paused && !accountPaused && deviceProfileActive &&
                    preferences.getBoolean("notification_feature_enabled", false) && NotificationAccessState.isGranted(this) &&
                    notificationState?.optBoolean("ownerGrantEnabled", false) == true &&
                    notificationState.optBoolean("enabled", false) && notificationState.optString("state") == "enabled"
                if (notificationReady) preferences.edit().putLong("notification_gate_confirmed_at", System.currentTimeMillis()).apply()
                else {
                    NotificationMetadataCaptureLock.withLock {
                        preferences.edit().putLong("notification_gate_confirmed_at", 0L).apply()
                        NotificationMetadataStore(this).use { it.clear() }
                    }
                }
                if (notificationReady) reconcileNotificationPermission()
                val healthReady = !paused && !accountPaused && deviceProfileActive && ownerGrantEnabled && deviceConsentEnabled && deviceHealthOsPermissionState == "not_required"
                if (healthReady || notificationReady) {
                    val capabilities = JSONObject(capsBody)
                    val interval = DeviceHealthSyncPolicy.normalizeInterval(capabilities.optInt("syncIntervalMinutes", 15))
                    val previousInterval = preferences.getInt("sync_interval_minutes", 15)
                    preferences.edit().putInt("sync_interval_minutes", interval).apply()
                    val requestedAt = capabilities.optString("syncRequestedAt").takeIf { it.isNotBlank() && it != "null" }
                    val handledRequestAt = preferences.getString("sync_request_handled_at", null)
                    val requestPending = requestedAt != null && requestedAt != handledRequestAt
                    if (requestPending) DeviceHealthSyncScheduler.schedule(this, 0L)
                    else if (previousInterval != interval) DeviceHealthSyncScheduler.schedule(this, DeviceHealthSyncPolicy.intervalMillis(interval))
                    else DeviceHealthSyncScheduler.ensureScheduled(this, interval)
                }
                else cancelScheduledSync()
                updatePauseUi()
            }
        }
    }

    private fun manualSync() {
        if (!privacyNoticeVerified || preferences.getString("privacy_notice_version", null) != DevicePrivacyNoticePolicy.VERSION) return
        if (paused) { showStatus("مکث محلی این دستگاه روشن است؛ هیچ داده‌ای خوانده یا ارسال نمی‌شود."); return }
        val client = api ?: run { showStatus("نشانی سرور تنظیم نشده است."); return }
        syncButton.isEnabled = false
        io.execute {
            val result = runCatching {
                val credentials = session?.credentials() ?: error(if (store.isRefreshUncertain()) "refresh_uncertain" else "device_not_enrolled")
                check(preferences.getString("privacy_notice_server_version", null) == preferences.getString("privacy_notice_version", null)) { "privacy_notice_required" }
                val notice = client.readPrivacyNotice(credentials.accessToken)
                check(notice.status == 200) { "privacy_notice_required" }
                val noticeJson = JSONObject(notice.body)
                check(DevicePrivacyNoticePolicy.canCollect(
                    preferences.getString("privacy_notice_version", null),
                    noticeJson.optString("requiredVersion"), noticeJson.optString("acceptedVersion"),
                )) { "privacy_notice_required" }
                val profileResponse = client.deviceProfile(credentials.accessToken)
                check(profileResponse.status == 200 && JSONObject(profileResponse.body).optString("status") == "active") { "device_not_active" }
                val caps = client.readCapabilities(credentials.accessToken)
                check(caps.status == 200) { "capability_state_unavailable" }
                val capsJson = JSONObject(caps.body)
                check(capsJson.has("accountPaused")) { "capability_state_unavailable" }
                check(!capsJson.optBoolean("accountPaused", true)) { "account_collection_paused" }
                val state = findHealthState(caps.body)
                val allowed = DeviceHealthSyncPolicy.canTransmit(
                    preferences.getBoolean("global_paused", true), state.optBoolean("ownerGrantEnabled", false),
                    state.optBoolean("enabled", false), state.optString("state"), state.optString("osPermissionState"),
                )
                check(allowed) { "consent_gate_closed" }
                // Re-fetch the server gate immediately before reading the battery.
                check(!preferences.getBoolean("global_paused", true)) { "consent_gate_closed" }
                check(DeviceCapabilityTransmitGate.allows(client.readCapabilities(credentials.accessToken), "device_health")) { "consent_gate_closed" }
                val health = DeviceHealthReader.read(this)
                check(!preferences.getBoolean("global_paused", true)) { "consent_gate_closed" }
                val sequence = preferences.getLong("heartbeat_sequence", 0L) + 1L
                check(preferences.edit().putLong("heartbeat_sequence", sequence).commit())
                check(!preferences.getBoolean("global_paused", true)) { "consent_gate_closed" }
                val sent = client.heartbeat(credentials.accessToken, sequence, health.batteryPercent, health.charging, DeviceInfoReader.read(this))
                check(sent.status == 202) { "heartbeat_rejected" }
                preferences.edit().putString("last_sync_at", Instant.now().toString()).apply()
                "همگام‌سازی سلامت دستگاه با موفقیت انجام شد."
            }
            postToUi {
                syncButton.isEnabled = !paused && !accountPaused && deviceProfileActive && ownerGrantEnabled && deviceConsentEnabled && deviceHealthOsPermissionState == "not_required"
                refreshDeviceStatus()
                showStatus(result.getOrElse {
                    when (it.message) {
                        "consent_gate_closed" -> "برای همگام‌سازی، هم مجوز مالک و هم رضایت دستگاه باید در سرور فعال باشند. هیچ داده‌ای خوانده نشد."
                        "account_collection_paused" -> "مکث سراسری حساب فعال است؛ هیچ داده‌ای خوانده یا ارسال نشد."
                        "privacy_notice_required" -> "برای ادامه، اطلاعیه حریم خصوصی را بپذیرید و اتصال به سرور را تازه کنید."
                        "refresh_uncertain" -> "نتیجه چرخش اعتبارنامه نامطمئن بود؛ برای ادامه با نام کاربری و رمز عبور دوباره وارد شوید."
                        "device_not_enrolled" -> "ابتدا دستگاه را متصل کنید."
                        else -> "همگام‌سازی ناموفق بود؛ داده‌ای خارج از مجوزها ارسال نشد."
                    }
                })
                refreshServerState()
            }
        }
    }

    private fun localizedDeviceStatus(status: String): String = when (status) {
        "active" -> "فعال"
        "pending" -> "در انتظار"
        "revoked" -> "لغوشده"
        "deleted" -> "حذف‌شده"
        else -> "نامشخص"
    }

    private fun localizedCapabilityState(state: String): String = when (state) {
        "enabled" -> "فعال"
        "disabled" -> "غیرفعال"
        "pending_permission" -> "در انتظار مجوز"
        "permission_denied" -> "مجوز رد شده"
        "paused" -> "متوقف"
        "revoked" -> "لغوشده"
        else -> "نامشخص"
    }
    private fun findHealthState(body: String): JSONObject {
        return findCapabilityState(body, "device_health")
    }

    private fun findCapabilityState(body: String, capability: String): JSONObject {
        val items = JSONObject(body).getJSONArray("items")
        for (index in 0 until items.length()) {
            val item = items.getJSONObject(index)
            if (item.optString("capability") == capability) return item
        }
        error("capability_state_missing")
    }

    private fun renderHealthConsent(enabled: Boolean) {
        if (!::healthSwitch.isInitialized) return
        rendering = true
        healthSwitch.isChecked = enabled
        healthSwitch.isEnabled = (!paused && !accountPaused) || enabled
        rendering = false
    }

    private fun updatePauseUi() {
        if (!::pauseButton.isInitialized) return
        pauseButton.text = if (paused) "ادامه همگام‌سازی این دستگاه" else "مکث همگام‌سازی این دستگاه"
        if (::syncButton.isInitialized) syncButton.isEnabled = !paused && !accountPaused && deviceProfileActive && ownerGrantEnabled && deviceConsentEnabled && deviceHealthOsPermissionState == "not_required"
        renderHealthConsent(deviceConsentEnabled)
        if (paused) activityStatus.text = "مکث محلی این دستگاه روشن است؛ هیچ داده‌ای خوانده یا ارسال نمی‌شود."
        else if (accountPaused) activityStatus.text = "مکث سراسری حساب فعال است؛ سرور دریافت داده از همه دستگاه‌ها را مسدود کرده است."
    }

    private fun cancelScheduledSync() {
        runCatching { DeviceHealthSyncScheduler.cancel(this) }
    }

    private fun clearPendingNotificationMetadata() {
        NotificationMetadataCaptureLock.withLock {
            NotificationMetadataStore(this).use { it.clear() }
        }
    }

    private fun showStatus(message: String) {
        if (::activityStatus.isInitialized) activityStatus.text = message
    }

    private fun refreshDeviceStatus() {
        if (!::deviceStatus.isInitialized) return
        val model = listOf(android.os.Build.MANUFACTURER, android.os.Build.MODEL)
            .filterNot { it.isNullOrBlank() }.distinct().joinToString(" ").ifBlank { "نامشخص" }
        val lastSync = preferences.getString("last_sync_at", null)?.let { value ->
            runCatching { java.time.format.DateTimeFormatter.ofPattern("yyyy/MM/dd HH:mm").withZone(java.time.ZoneId.systemDefault()).format(Instant.parse(value)) }.getOrNull()
        } ?: "هنوز انجام نشده"
        val battery = if (!paused && !accountPaused && deviceProfileActive && ownerGrantEnabled && deviceConsentEnabled && deviceHealthOsPermissionState == "not_required") {
            runCatching {
                val snapshot = DeviceHealthReader.read(this)
                snapshot.batteryPercent?.let { "$it٪" } ?: "نامشخص"
            }.getOrDefault("در دسترس نیست")
        } else "پس از فعال شدن مجوزها"
        deviceStatus.text = getString(R.string.device_status, model, battery, lastSync)
    }

    private fun postToUi(action: () -> Unit) {
        if (destroyed.get()) return
        runOnUiThread { if (!destroyed.get()) action() }
    }

    override fun onDestroy() {
        destroyed.set(true)
        io.shutdownNow()
        super.onDestroy()
    }

}

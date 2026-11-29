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
    private data class PendingNotificationConsentReport(
        val enabled: Boolean,
        val permissionState: String,
        val actionAt: String,
        val credentialsOverride: DeviceCredentials?,
        val localSessionRevokedForSafety: Boolean,
        val localSessionRevocationConfirmed: Boolean,
    )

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
    private var permissionNotificationSwitch: Switch? = null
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
    private var notificationConsentReportInFlight = false
    private var pendingNotificationConsentReport: PendingNotificationConsentReport? = null
    private var notificationConsentRevocationPreparationInFlight = false
    private val healthConsentReportFlight = DeviceConsentReportFlight()
    private var healthConsentRevocationPreparationInFlight = false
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
            isEnabled = true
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
                if (!paused) {
                    // Persist the pause before waiting for an in-flight notification upload.
                    paused = true
                    val pauseSaved = preferences.edit().putBoolean("global_paused", true)
                        .putLong("notification_gate_confirmed_at", 0L).commit()
                    cancelScheduledSync()
                    isEnabled = false
                    if (!pauseSaved) {
                        io.execute { failClosedLocalCollectionSession() }
                    } else NotificationMetadataCaptureLock.executeAsync(io) {
                        val cleared = runCatching { NotificationMetadataStore(this@MainActivity).use { it.clear() }; true }.getOrDefault(false)
                        if (!cleared) failClosedLocalCollectionSession()
                        postToUi { pauseButton.isEnabled = true; updatePauseUi() }
                    }
                    updatePauseUi()
                } else {
                    // Never reopen collection until stale notification metadata is cleared.
                    isEnabled = false
                    io.execute {
                        val queueCleared = runCatching {
                            NotificationMetadataCaptureLock.withLock { NotificationMetadataStore(this@MainActivity).use { it.clear() }; true }
                        }.getOrDefault(false)
                        val resumed = queueCleared && runCatching {
                            preferences.edit().putBoolean("global_paused", false).commit()
                        }.getOrDefault(false)
                        if (!resumed) failClosedLocalCollectionSession()
                        postToUi {
                            pauseButton.isEnabled = true
                            if (resumed) {
                                paused = false
                                refreshServerState()
                            } else {
                                paused = true
                                showStatus("صف اعلان‌ها پاک نشد یا مکث ذخیره نشد؛ برای جلوگیری از ارسال داده قدیمی، دستگاه در حالت امن باقی ماند.")
                                updatePauseUi()
                            }
                        }
                    }
                }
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
        if (::profileStatus.isInitialized && DevicePrivacyNoticePolicy.shouldVerifyOnResume(
                privacyNoticeVerified,
                if (::preferences.isInitialized) preferences.getString("privacy_notice_version", null) else null,
            )) {
            verifyCurrentPrivacyNoticeBeforeLogin()
        } else if (::profileStatus.isInitialized && privacyNoticeVerified &&
            preferences.getString("privacy_notice_version", null) == DevicePrivacyNoticePolicy.VERSION) {
            reconcileNotificationPermission()
            refreshServerState()
        }
    }

    // commit() is intentional: consent and activation intent must be durable before opening OS settings.
    @SuppressLint("ApplySharedPref")
    private fun onNotificationAction() {
        if (!privacyNoticeVerified) return
        if (preferences.getStringSet("notification_approved_packages", emptySet()).isNullOrEmpty()) {
            showStatus("هیچ برنامه کاری توسط سازمان بررسی و تأیید نشده است؛ دریافت فراداده اعلان غیرفعال می‌ماند.")
            return
        }
        val enabled = preferences.getBoolean("notification_feature_enabled", false) &&
            !DeviceCredentialOperationLock.notificationCollectionRevokedInProcess
        if (enabled) {
            AlertDialog.Builder(this).setTitle("توقف دریافت اعلان‌ها")
                .setMessage("رضایت این دستگاه لغو می‌شود و صف محلی اعلان‌های ارسال‌نشده پاک خواهد شد. تاریخچه قبلی سرور از پنل مالک قابل حذف است.")
                .setNegativeButton("بازگشت", null)
                .setPositiveButton("توقف و لغو رضایت") { _, _ ->
                    val actionAt = Instant.now().toString()
                    DeviceCredentialOperationLock.onNotificationCollectionRevocationStarted()
                    val withdrawn = NotificationConsentPolicy.afterExplicitWithdrawal()
                    val persisted = preferences.edit().putBoolean("notification_consent_accepted", withdrawn.consentAccepted)
                        .putBoolean("notification_feature_enabled", withdrawn.featureEnabled)
                        .putBoolean("notification_activation_requested", withdrawn.activationRequested)
                        .putBoolean("notification_consent_report_pending", true)
                        .putBoolean("notification_consent_action_enabled", false)
                        .putString("notification_consent_action_at", actionAt)
                        .putLong("notification_gate_confirmed_at", 0L).commit()
                    prepareNotificationConsentWithdrawal(actionAt, persisted)
                }.show()
            return
        }
        if (preferences.getStringSet("notification_user_allowed_packages", emptySet()).isNullOrEmpty()) {
            showStatus("ابتدا برنامه‌هایی را که اجازه دریافت فراداده اعلان دارند انتخاب کنید.")
            showNotificationAppPicker()
            return
        }
        val openSettings: (String) -> Unit = openSettings@{ actionAt ->
            val saved = preferences.edit().putBoolean("notification_activation_requested", true)
                .putBoolean("notification_consent_report_pending", true)
                .putBoolean("notification_consent_action_enabled", true)
                .putString("notification_consent_action_at", actionAt).commit()
            if (!saved) {
                showStatus("ثبت زمان اقدام رضایت ممکن نشد؛ دسترسی اعلان فعال نشد.")
                return@openSettings
            }
            runCatching { startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) }
                .onFailure { showStatus("صفحه تنظیمات دسترسی اعلان در این نسخه اندروید باز نشد؛ از تنظیمات برنامه آن را فعال کنید.") }
        }
        if (preferences.getBoolean("notification_consent_accepted", false) &&
            !DeviceCredentialOperationLock.notificationCollectionRevokedInProcess) {
            openSettings(Instant.now().toString())
            return
        }
        AlertDialog.Builder(this).setTitle("رضایت آگاهانه برای فراداده اعلان‌ها")
            .setMessage("با فعال‌سازی، فقط اعلان‌های برنامه‌هایی که مالک در پنل انتخاب کرده است ثبت می‌شوند: نام بسته و نام نمایشی برنامه، زمان، دسته‌بندی، شناسه هش‌شده و وضعیت حذف. متن و عنوان پیام، اشخاص، تصویر، محتوای اعلان و رمزهای ورود خوانده یا منتقل نمی‌شوند. تاریخچه از زمان فعال‌سازی آغاز می‌شود و حداکثر ۳۰ روز نگهداری خواهد شد. می‌توانید هر زمان دریافت را متوقف یا رضایت را لغو کنید.")
            .setNegativeButton("انصراف", null)
            .setPositiveButton("می‌پذیرم و ادامه می‌دهم") { _, _ ->
                val actionAt = Instant.now().toString()
                io.execute {
                    val saved = NotificationMetadataCaptureLock.withLock {
                    val queueCleared = runCatching { NotificationMetadataStore(this).use { it.clear() }; true }.getOrDefault(false)
                    if (!queueCleared) return@withLock false
                    val committed = preferences.edit().putBoolean("notification_consent_accepted", true)
                        .putBoolean("notification_feature_enabled", false)
                        .putBoolean("notification_activation_requested", false)
                        .putBoolean("notification_consent_report_pending", true)
                        .putBoolean("notification_consent_action_enabled", true)
                        .putString("notification_consent_action_at", actionAt)
                        .putLong("notification_gate_confirmed_at", 0L).commit()
                    if (committed) DeviceCredentialOperationLock.onExplicitNotificationConsentPersisted()
                    committed
                    }
                    postToUi {
                        if (saved) openSettings(actionAt) else showStatus("ثبت زمان رضایت ممکن نشد؛ دسترسی اعلان فعال نشد.")
                    }
                }
            }.show()
    }

    private fun showNotificationAppPicker() {
        if (!privacyNoticeVerified) return
        val approvedPackages = preferences.getStringSet("notification_approved_packages", emptySet())?.toSet().orEmpty()
        if (approvedPackages.isEmpty()) {
            showStatus("هیچ برنامه کاری توسط سازمان بررسی و تأیید نشده است؛ امکان انتخاب یا جمع‌آوری اعلان وجود ندارد.")
            return
        }
        // Show only the organization-reviewed package IDs. Never enumerate installed apps.
        val apps = approvedPackages.sorted().map { it to NotificationMetadataPolicy.safeAppLabel(it) }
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
        val approvedPackages = preferences.getStringSet("notification_approved_packages", emptySet())?.toSet().orEmpty()
        if (selected.any { it !in approvedPackages }) {
            showStatus("فقط برنامه‌هایی که سازمان از قبل بررسی و تأیید کرده است قابل انتخاب هستند.")
            return
        }
        if (selected.size > NotificationMetadataPolicy.MAX_SELECTED_PACKAGES) {
            showStatus("حداکثر ${NotificationMetadataPolicy.MAX_SELECTED_PACKAGES} برنامه قابل انتخاب است.")
            return
        }
        io.execute {
            val saved = NotificationMetadataCaptureLock.withLock {
                val committed = preferences.edit().putStringSet("notification_user_allowed_packages", selected.toSet()).commit()
                if (committed) NotificationMetadataStore(this).use { it.discardNotAllowed(selected) }
                committed
            }
            postToUi {
                if (saved) {
                    showStatus("انتخاب برنامه‌ها ذخیره شد؛ فقط اشتراک برنامه‌های انتخابی با فهرست مجاز مالک ثبت می‌شود.")
                    if (::notificationStatus.isInitialized) notificationStatus.text = getString(R.string.notification_selected_count, selected.size)
                } else showStatus("ذخیره انتخاب برنامه‌ها ناموفق بود؛ دوباره تلاش کنید.")
            }
        }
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
                val approvedPackages = preferences.getStringSet("notification_approved_packages", emptySet())?.toSet().orEmpty()
                if (!NotificationMetadataPolicy.isValidPackageName(value, approvedPackages)) {
                    showStatus("این شناسه بسته معتبر نیست یا در فهرست دقیق برنامه‌های کاری تأییدشده سازمان قرار ندارد.")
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
        val approvedNotificationPackages = preferences.getStringSet("notification_approved_packages", emptySet())?.toSet().orEmpty()
        val selectedCount = preferences.getStringSet("notification_user_allowed_packages", emptySet())?.size ?: 0
        val notificationState = when {
            approvedNotificationPackages.isEmpty() -> "هیچ برنامه کاری توسط سازمان تأیید نشده است؛ جمع‌آوری فراداده اعلان غیرفعال است"
            !NotificationAccessState.isGranted(this) -> getString(R.string.permission_notification_not_granted)
            DeviceCredentialOperationLock.notificationCollectionRevokedInProcess || !preferences.getBoolean("notification_consent_accepted", false) || !preferences.getBoolean("notification_feature_enabled", false) -> getString(R.string.permission_notification_consent_off)
            selectedCount == 0 -> getString(R.string.permission_notification_no_apps)
            else -> resources.getQuantityString(R.plurals.permission_notification_apps_selected, selectedCount, selectedCount)
        }
        val healthState = when {
            !deviceProfileActive -> getString(R.string.permission_health_not_connected)
            !ownerGrantEnabled -> getString(R.string.permission_health_owner_grant_off)
            DeviceCredentialOperationLock.healthCollectionRevokedInProcess || !preferences.getBoolean("device_health_local_consent_enabled", false) || preferences.getBoolean("device_health_consent_report_pending", false) -> getString(R.string.permission_health_device_consent_off)
            accountPaused || paused -> getString(R.string.permission_health_paused)
            else -> getString(R.string.permission_health_enabled)
        }
        val noticeState = if (DevicePrivacyNoticePolicy.canCollect(
                preferences.getString("privacy_notice_version", null),
                preferences.getString("privacy_notice_required_version", null),
                preferences.getString("privacy_notice_server_version", null),
            )) getString(R.string.permission_notice_current)
            else getString(R.string.permission_notice_required)
        val density = resources.displayMetrics.density
        fun dp(value: Int) = (value * density).toInt()
        fun disclosure(title: String, detail: String, enabled: Boolean, checked: Boolean = false, onChange: ((Boolean, Switch) -> Unit)? = null): LinearLayout {
            val row = LinearLayout(this).apply {
                orientation = LinearLayout.VERTICAL
                setPadding(dp(12), dp(10), dp(12), dp(10))
                background = android.graphics.drawable.GradientDrawable().apply {
                    setColor(android.graphics.Color.WHITE)
                    setStroke(dp(1), android.graphics.Color.rgb(220, 228, 236))
                    cornerRadius = dp(12).toFloat()
                }
            }
            val toggle = Switch(this).apply {
                text = title
                textSize = 15f
                textDirection = View.TEXT_DIRECTION_RTL
                isEnabled = enabled
                isChecked = checked
                onChange?.let { listener -> setOnCheckedChangeListener { button, value -> if (button.isPressed) listener(value, this) } }
            }
            val description = TextView(this).apply {
                text = detail
                textSize = 12f
                textDirection = View.TEXT_DIRECTION_RTL
                gravity = Gravity.END
                setTextColor(android.graphics.Color.rgb(75, 85, 99))
            }
            row.addView(toggle)
            row.addView(description)
            return row
        }
        val content = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            layoutDirection = View.LAYOUT_DIRECTION_RTL
            setPadding(dp(16), dp(8), dp(16), dp(8))
        }
        fun add(row: View) { content.addView(row, LinearLayout.LayoutParams(-1, -2).apply { bottomMargin = dp(10) }) }
        add(TextView(this).apply {
            text = "هر سوییچ فقط همان دسته داده را کنترل می‌کند. خاموش بودن به معنی توقف جمع‌آوری آن دسته است؛ پذیرش اطلاعیه به‌تنهایی هیچ قابلیتی را روشن نمی‌کند."
            textSize = 13f
            textDirection = View.TEXT_DIRECTION_RTL
            gravity = Gravity.END
        })
        add(disclosure("سلامت پایه دستگاه", "$healthState\nفقط سازنده، مدل، نسخه سیستم و برنامه، درصد باتری و وضعیت شارژ؛ نیازمند رضایت همین گوشی و مجوز جداگانه مالک.",
            deviceProfileActive && (!paused && !accountPaused || preferences.getBoolean("device_health_local_consent_enabled", false)),
            preferences.getBoolean("device_health_local_consent_enabled", false) && !preferences.getBoolean("device_health_consent_report_pending", false) &&
                !DeviceCredentialOperationLock.healthCollectionRevokedInProcess) { checked, toggle ->
            rendering = true
            healthSwitch.isChecked = checked
            rendering = false
            onHealthConsentChanged(checked, toggle)
        })
        val notificationEnabled = approvedNotificationPackages.isNotEmpty() && preferences.getBoolean("notification_feature_enabled", false) &&
            !DeviceCredentialOperationLock.notificationCollectionRevokedInProcess
        add(disclosure("فراداده اعلان برنامه‌های انتخابی", "$notificationState\nفقط شناسه برنامه، دسته‌بندی، زمان، هش شناسه اعلان و وضعیت حذف؛ بدون عنوان، متن، فرستنده، تصویر یا محتوای پیام. نیازمند انتخاب برنامه در همین گوشی، رضایت جداگانه، مجوز Android و تأیید مالک.",
            approvedNotificationPackages.isNotEmpty() && (!accountPaused || notificationEnabled), notificationEnabled) { checked, toggle ->
            // Reuse the established consent, allowlist and Android-settings flow; never bypass its gates.
            permissionNotificationSwitch = toggle
            if (checked != preferences.getBoolean("notification_feature_enabled", false)) {
                onNotificationAction()
                toggle.isChecked = preferences.getBoolean("notification_feature_enabled", false)
            }
        })
        add(disclosure("پیامک و محتوای پیام‌ها — جمع‌آوری نمی‌شود", "این نسخه پیامک، متن پیام‌ها، فرستنده، شماره تلفن یا محتوای پیام‌رسان‌ها را نمی‌خواند و به سرور ارسال نمی‌کند.", false))
        add(disclosure("مخاطبین و دفترچه تلفن — جمع‌آوری نمی‌شود", "نام، شماره، ایمیل و سایر اطلاعات مخاطبین قابل دسترسی یا انتقال نیستند.", false))
        add(disclosure("گزارش تماس و ضبط مکالمه — جمع‌آوری نمی‌شود", "تاریخچه تماس، شماره طرفین، مدت تماس و صدای مکالمه جمع‌آوری نمی‌شود.", false))
        add(disclosure("موقعیت مکانی — جمع‌آوری نمی‌شود", "GPS، موقعیت پس‌زمینه و تاریخچه مسیر در این نسخه وجود ندارد.", false))
        add(disclosure("فایل، دوربین، میکروفون و صفحه‌نمایش — جمع‌آوری نمی‌شود", "فایل‌ها، عکس/ویدئو، صدا، تصویر صفحه و محتوای clipboard خوانده یا منتقل نمی‌شوند.", false))
        add(TextView(this).apply {
            text = getString(R.string.permission_center_footer, noticeState)
            textSize = 12f
            textDirection = View.TEXT_DIRECTION_RTL
            gravity = Gravity.END
            setTextColor(android.graphics.Color.rgb(75, 85, 99))
        })
        val scroll = ScrollView(this).apply { isFillViewport = true; addView(content) }
        val dialog = AlertDialog.Builder(this)
            .setTitle(getString(R.string.permission_center_title))
            .setView(scroll)
            .setPositiveButton(getString(R.string.permission_select_notification_apps)) { _, _ -> showNotificationAppPicker() }
            .setNeutralButton(getString(R.string.permission_android_notification_access)) { _, _ ->
                runCatching { startActivity(Intent(Settings.ACTION_NOTIFICATION_LISTENER_SETTINGS)) }
                    .onFailure { showStatus("صفحه تنظیمات دسترسی اعلان در این نسخه اندروید باز نشد.") }
            }
            .setNegativeButton(getString(R.string.common_close), null)
            .create()
        dialog.setOnShowListener { dialog.window?.setLayout(WindowManager.LayoutParams.MATCH_PARENT, (resources.displayMetrics.heightPixels * 0.88f).toInt()) }
        dialog.show()
    }

    private fun setPrivacyGateControlsEnabled(enabled: Boolean) {
        val allowed = enabled && privacyNoticeVerified &&
            preferences.getString("privacy_notice_version", null) == DevicePrivacyNoticePolicy.VERSION
        usernameInput.isEnabled = allowed
        passwordInput.isEnabled = allowed
        passwordLoginButton.isEnabled = allowed
        unlinkButton.isEnabled = allowed
        pauseButton.isEnabled = allowed && !accountPaused
        syncButton.isEnabled = allowed && !DeviceCredentialOperationLock.healthCollectionRevokedInProcess && !paused && !accountPaused && deviceProfileActive && ownerGrantEnabled && deviceConsentEnabled &&
            preferences.getBoolean("device_health_local_consent_enabled", false) && !preferences.getBoolean("device_health_consent_report_pending", false)
        permissionCenterButton.isEnabled = allowed
        val locallyEnabled = !DeviceCredentialOperationLock.healthCollectionRevokedInProcess && preferences.getBoolean("device_health_local_consent_enabled", false)
        healthSwitch.isEnabled = allowed && (!paused && !accountPaused || locallyEnabled)
        val hasApprovedNotificationPackages = !preferences.getStringSet("notification_approved_packages", emptySet()).isNullOrEmpty()
        notificationButton.isEnabled = allowed && hasApprovedNotificationPackages && (!paused && !accountPaused || preferences.getBoolean("notification_feature_enabled", false))
        notificationAppsButton.isEnabled = allowed && hasApprovedNotificationPackages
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
                val notice = JSONObject(response.body)
                val required = notice.optString("requiredVersion")
                check(required.matches(Regex("[A-Za-z0-9._-]{1,32}"))) { "privacy_notice_version_invalid" }
                val approvedPackagesJson = notice.optJSONArray("approvedNotificationPackages") ?: org.json.JSONArray()
                val approvedPackages = (0 until approvedPackagesJson.length()).mapNotNull { index ->
                    approvedPackagesJson.optString(index).takeIf { it.isNotBlank() && NotificationMetadataPolicy.isValidPackageName(it, setOf(it)) }
                }.toSet()
                val disclosure = notice.optJSONObject("disclosure") ?: error("privacy_disclosure_not_configured")
                fun disclosureValue(key: String) = disclosure.optString(key).takeIf { it.isNotBlank() && it != "null" }
                val controller = disclosureValue("controllerName")
                val contact = disclosureValue("privacyContact")
                val processor = disclosureValue("dataProcessorName")
                val region = disclosureValue("dataRegion")
                val backupRetention = disclosureValue("backupRetention")
                val auditRetention = disclosureValue("auditRetention")
                check(disclosure.optBoolean("configured", false) && DevicePrivacyNoticePolicy.hasRequiredDisclosureDetails(
                    controller, contact, processor, region, backupRetention, auditRetention,
                )) { "privacy_disclosure_not_configured" }
                val previousApprovedPackages = preferences.getStringSet("notification_approved_packages", emptySet())?.toSet().orEmpty()
                val approvedPackagesChanged = previousApprovedPackages != approvedPackages
                val disclosureEditor = preferences.edit().putStringSet("notification_approved_packages", approvedPackages)
                    .putString("privacy_notice_controller_name", controller)
                    .putString("privacy_notice_contact", contact).putString("privacy_notice_processor", processor)
                    .putString("privacy_notice_data_region", region).putString("privacy_notice_backup_retention", backupRetention)
                    .putString("privacy_notice_audit_retention", auditRetention)
                if (approvedPackagesChanged) {
                    disclosureEditor.putStringSet("notification_user_allowed_packages", emptySet())
                        .putBoolean("notification_consent_accepted", false)
                        .putBoolean("notification_feature_enabled", false)
                        .putBoolean("notification_activation_requested", false)
                        .putBoolean("notification_consent_report_pending", true)
                        .putBoolean("notification_consent_action_enabled", false)
                        .putString("notification_consent_action_at", Instant.now().toString())
                        .putLong("notification_gate_confirmed_at", 0L)
                }
                val disclosureSaved = NotificationMetadataCaptureLock.withLock {
                    val saved = disclosureEditor.commit()
                    if (saved && approvedPackagesChanged) NotificationMetadataStore(this).use { it.clear() }
                    saved
                }
                check(disclosureSaved) { "privacy_disclosure_persistence_failed" }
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
                        reason == "privacy_disclosure_not_configured" -> "هویت حقوقی سازمان، راه تماس حریم خصوصی، پردازشگر، محل داده یا مدت نگهداری پشتیبان در تنظیمات سرور کامل نشده است؛ پذیرش و ثبت دستگاه تا تکمیل آن متوقف است."
                        reason == "privacy_disclosure_persistence_failed" -> "ذخیره اطلاعات شفافیت سازمان روی این گوشی ممکن نشد؛ پذیرش و ورود متوقف است."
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
        val density = resources.displayMetrics.density
        fun noticeDp(value: Int) = (value * density).toInt()
        val noticeContent = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding(noticeDp(20), noticeDp(12), noticeDp(20), noticeDp(8))
        }
        val noticeText = TextView(this).apply {
            text = getString(R.string.privacy_notice_body, requiredVersion,
                preferences.getString("privacy_notice_controller_name", "ثبت نشده") ?: "ثبت نشده",
                preferences.getString("privacy_notice_contact", "ثبت نشده") ?: "ثبت نشده",
                preferences.getString("privacy_notice_processor", "ثبت نشده") ?: "ثبت نشده",
                preferences.getString("privacy_notice_data_region", "ثبت نشده") ?: "ثبت نشده",
                preferences.getString("privacy_notice_backup_retention", "ثبت نشده") ?: "ثبت نشده",
                preferences.getString("privacy_notice_audit_retention", "ثبت نشده") ?: "ثبت نشده")
            textSize = 14f
            textDirection = View.TEXT_DIRECTION_FIRST_STRONG
            gravity = Gravity.START
            setTextColor(android.graphics.Color.rgb(31, 41, 55))
            setPadding(noticeDp(4), noticeDp(4), noticeDp(4), noticeDp(12))
        }
        val noticeScroll = ScrollView(this).apply {
            isFillViewport = false
            addView(noticeText, android.view.ViewGroup.LayoutParams(
                android.view.ViewGroup.LayoutParams.MATCH_PARENT,
                android.view.ViewGroup.LayoutParams.WRAP_CONTENT,
            ))
        }
        noticeContent.addView(noticeScroll, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, 0, 1f,
        ))
        val acceptance = CheckBox(this).apply {
            text = getString(R.string.privacy_notice_acceptance)
            textSize = 14f
            textDirection = View.TEXT_DIRECTION_FIRST_STRONG
            setPadding(noticeDp(8), noticeDp(12), noticeDp(8), noticeDp(12))
        }
        noticeContent.addView(acceptance, LinearLayout.LayoutParams(
            LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT,
        ))
        val dialog = AlertDialog.Builder(this)
            .setTitle(getString(R.string.privacy_notice_title))
            .setView(noticeContent)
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
                // Continue into the per-capability disclosure screen after the user accepts the notice.
                showPermissionCenter()
            }
        }
        dialog.show()
    }

    private fun reconcileNotificationPermission() {
        val consentExpired = invalidateExpiredNotificationConsent()
        val granted = NotificationAccessState.isGranted(this)
        val enabled = preferences.getBoolean("notification_feature_enabled", false) &&
            !DeviceCredentialOperationLock.notificationCollectionRevokedInProcess
        if (!granted && enabled) {
            val actionAt = Instant.now().toString()
            DeviceCredentialOperationLock.onNotificationCollectionRevocationStarted()
            val withdrawalPersisted = preferences.edit().putBoolean("notification_feature_enabled", false)
                .putBoolean("notification_activation_requested", false)
                .putBoolean("notification_consent_report_pending", true)
                .putBoolean("notification_consent_action_enabled", false)
                .putString("notification_consent_action_at", actionAt)
                .putLong("notification_gate_confirmed_at", 0L).commit()
            io.execute {
                val credentialsBeforeWithdrawal = runCatching { session?.storedCredentialsForRevocation() }.getOrNull()
                val queueCleared = runCatching {
                    NotificationMetadataCaptureLock.withLock { NotificationMetadataStore(this).use { it.clear() }; true }
                }.getOrDefault(false)
                val localWithdrawalReady = withdrawalPersisted && queueCleared
                val localSessionRevocationConfirmed = if (!localWithdrawalReady) failClosedLocalCollectionSession(
                    notificationConsentActionAt = actionAt,
                    notificationConsentReportPending = true,
                ) else false
                postToUi {
                    reportNotificationConsent(
                        false, "denied", actionAt,
                        credentialsOverride = credentialsBeforeWithdrawal.takeIf { !localWithdrawalReady },
                        localSessionRevokedForSafety = !localWithdrawalReady,
                        localSessionRevocationConfirmed = localSessionRevocationConfirmed,
                    )
                }
            }
        } else if (preferences.getBoolean("notification_consent_report_pending", false) &&
            !preferences.getBoolean("notification_consent_action_enabled", false)) {
            val actionAt = preferences.getString("notification_consent_action_at", null) ?: Instant.now().toString()
            reportNotificationConsent(false, if (granted) "granted" else "denied", actionAt)
        } else if (!DeviceCredentialOperationLock.notificationCollectionRevokedInProcess && granted && preferences.getBoolean("notification_consent_accepted", false) &&
            preferences.getBoolean("notification_activation_requested", false) && !enabled) {
            val actionAt = preferences.getString("notification_consent_action_at", null) ?: Instant.now().toString()
            reportNotificationConsent(true, "granted", actionAt)
        }
        if (::notificationStatus.isInitialized) {
            notificationStatus.text = when {
                consentExpired -> "نسخه رضایت یا اطلاعیه حریم خصوصی اعلان‌ها تغییر کرده است؛ دریافت متوقف شد. برای ادامه باید متن جاری را بپذیرید و رضایت تازه ثبت کنید."
                !granted -> "دسترسی ویژه اندروید فعال نیست؛ برای فعال‌سازی فقط یک‌بار وارد تنظیمات شوید."
                enabled -> "دسترسی فعال است؛ فقط برنامه‌های انتخاب‌شده و فراداده غیرمحتوایی دریافت می‌شوند."
                preferences.getBoolean("notification_activation_requested", false) -> "دسترسی اندروید فعال است؛ در انتظار تأیید مجوز مالک و ثبت رضایت در سرور."
                else -> "دسترسی اندروید فعال است، اما دریافت اعلان‌ها هنوز با رضایت شما شروع نشده است."
            }
            notificationButton.text = if (consentExpired) "ثبت رضایت تازه" else if (enabled) "توقف و لغو رضایت اعلان‌ها" else if (granted) "فعال‌سازی دریافت اعلان‌های مجاز" else "راه‌اندازی دسترسی اعلان‌ها"
        }
        permissionNotificationSwitch?.isChecked = preferences.getBoolean("notification_feature_enabled", false) &&
            !DeviceCredentialOperationLock.notificationCollectionRevokedInProcess
    }

    private fun invalidateExpiredNotificationConsent(): Boolean {
        if (notificationConsentRevocationPreparationInFlight) return true
        val body = latestCapabilitiesBody ?: return false
        val state = runCatching { findCapabilityState(body, "selected_notification_metadata") }.getOrNull() ?: return false
        val stateExpired = state.optString("state") == "expired"
        if (!stateExpired && !state.optBoolean("deviceConsentEnabled", false)) return false
        val consentVersion = state.optString("consentVersion").takeIf { it.isNotBlank() && it != "null" }
        val acceptedVersion = state.optString("acceptedConsentVersion").takeIf { it.isNotBlank() && it != "null" }
        if (!stateExpired && DeviceConsentVersionPolicy.isCurrent(consentVersion, acceptedVersion)) return false
        val expired = NotificationConsentPolicy.afterConsentVersionExpiry()
        val actionAt = Instant.now().toString()
        DeviceCredentialOperationLock.onNotificationCollectionRevocationStarted()
        val persisted = preferences.edit()
            .putBoolean("notification_consent_accepted", expired.consentAccepted)
            .putBoolean("notification_feature_enabled", expired.featureEnabled)
            .putBoolean("notification_activation_requested", expired.activationRequested)
            .putBoolean("notification_consent_report_pending", true)
            .putBoolean("notification_consent_action_enabled", false)
            .putString("notification_consent_action_at", actionAt)
            .putLong("notification_gate_confirmed_at", 0L)
            .commit()
        prepareNotificationConsentWithdrawal(actionAt, persisted)
        return true
    }

    /** Prepare local withdrawal on IO so a worker's in-flight HTTP send cannot freeze the UI. */
    private fun prepareNotificationConsentWithdrawal(actionAt: String, withdrawalPersisted: Boolean) {
        notificationConsentRevocationPreparationInFlight = true
        io.execute {
            val credentialsBeforeWithdrawal = runCatching { session?.storedCredentialsForRevocation() }.getOrNull()
            val queueCleared = runCatching {
                NotificationMetadataCaptureLock.withLock {
                    NotificationMetadataStore(this).use { it.clear() }
                    true
                }
            }.getOrDefault(false)
            val localWithdrawalReady = withdrawalPersisted && queueCleared
            val localSessionRevocationConfirmed = if (!localWithdrawalReady) failClosedLocalCollectionSession(
                notificationConsentActionAt = actionAt,
                notificationConsentReportPending = true,
            ) else false
            postToUi {
                notificationConsentRevocationPreparationInFlight = false
                // A stale enable/report queued while cleanup waited must not supersede this revoke.
                pendingNotificationConsentReport = null
                reportNotificationConsent(
                    false,
                    if (NotificationAccessState.isGranted(this)) "granted" else "denied",
                    actionAt,
                    credentialsOverride = credentialsBeforeWithdrawal.takeIf { !localWithdrawalReady },
                    localSessionRevokedForSafety = !localWithdrawalReady,
                    localSessionRevocationConfirmed = localSessionRevocationConfirmed,
                )
            }
        }
    }

    private fun reportNotificationConsent(
        enabled: Boolean,
        permissionState: String,
        actionAt: String,
        credentialsOverride: DeviceCredentials? = null,
        localSessionRevokedForSafety: Boolean = false,
        localSessionRevocationConfirmed: Boolean = false,
    ) {
        if (notificationConsentRevocationPreparationInFlight) {
            pendingNotificationConsentReport = PendingNotificationConsentReport(
                enabled, permissionState, actionAt, credentialsOverride,
                localSessionRevokedForSafety, localSessionRevocationConfirmed,
            )
            return
        }
        if (notificationConsentReportInFlight) {
            pendingNotificationConsentReport = PendingNotificationConsentReport(
                enabled, permissionState, actionAt, credentialsOverride,
                localSessionRevokedForSafety, localSessionRevocationConfirmed,
            )
            if (localSessionRevokedForSafety) showStatus("جمع‌آوری محلی در حالت توقف امن است؛ گزارش لغو سرور در حال انجام درخواست قبلی است و پس از پایان باید دوباره بررسی شود.")
            return
        }
        val client = api ?: run {
            if (localSessionRevokedForSafety) showStatus(
                if (localSessionRevocationConfirmed) "اعتبارنامه محلی حذف شد؛ نشانی سرور موجود نیست و مالک باید مجوز اعلان را از پنل لغو کند."
                else "قفل ایمنی این اجرا فعال است، اما حذف اعتبارنامه محلی تأیید نشد و نشانی سرور نیز موجود نیست؛ برنامه را دوباره راه‌اندازی نکنید."
            )
            return
        }
        notificationConsentReportInFlight = true
        io.execute {
            val credentials = credentialsOverride ?: runCatching { session?.credentials() }.getOrNull()
            if (credentials == null) {
                postToUi {
                    notificationConsentReportInFlight = false
                    val pendingReport = pendingNotificationConsentReport
                    pendingNotificationConsentReport = null
                    showStatus(when {
                        localSessionRevokedForSafety && localSessionRevocationConfirmed -> "اعتبارنامه محلی حذف شد؛ لغو سرور هنوز تأیید نشده و مالک باید مجوز اعلان را از پنل لغو کند."
                        localSessionRevokedForSafety -> "قفل ایمنی این اجرا فعال است، اما حذف اعتبارنامه محلی تأیید نشد و لغو سرور نیز انجام نشد؛ برنامه را دوباره راه‌اندازی نکنید و با مالک تماس بگیرید."
                        enabled -> "ابتدا دستگاه را متصل کنید؛ رضایت اعلان فعال نشد."
                        else -> "جمع‌آوری محلی متوقف است؛ ثبت لغو سرور پس از اتصال دوباره تلاش می‌شود."
                    })
                    pendingReport?.let {
                        reportNotificationConsent(
                            it.enabled, it.permissionState, it.actionAt, it.credentialsOverride,
                            it.localSessionRevokedForSafety, it.localSessionRevocationConfirmed,
                        )
                    }
                }
                return@execute
            }
            val response = runCatching {
                val caps = client.readCapabilities(credentials.accessToken)
                check(caps.status == 200)
                val root = JSONObject(caps.body)
                val state = findCapabilityState(caps.body, "selected_notification_metadata")
                val consentVersion = root.optString("acceptedNotificationConsentVersion")
                    .takeIf { it.isNotBlank() && it != "null" }
                    ?: state.optString("consentVersion").takeIf { it.isNotBlank() && it != "null" }
                    ?: error("consent_version_unavailable")
                check(NotificationConsentReportPolicy.allows(
                    enabled, root.optBoolean("accountPaused", true), state.optBoolean("ownerGrantEnabled", false),
                    consentVersion, "notification-metadata-v2",
                )) { "notification_consent_gate_closed" }
                val expectedVersion = DeviceConsentStateVersionPolicy.expectedVersion(state.optLong("version", -1L))
                    ?: error("consent_state_version_unavailable")
                client.reportCapabilities(credentials.accessToken, "selected_notification_metadata", enabled,
                    expectedVersion, consentVersion, permissionState, actionAt)
            }.getOrNull()
            postToUi {
                notificationConsentReportInFlight = false
                val pendingReport = pendingNotificationConsentReport
                pendingNotificationConsentReport = null
                if (response?.status == 200) {
                    preferences.edit().putBoolean("notification_feature_enabled", enabled)
                        .putBoolean("notification_activation_requested", enabled)
                        .putBoolean("notification_consent_report_pending", false)
                        .putLong("notification_gate_confirmed_at", 0L).apply()
                    permissionNotificationSwitch?.isChecked = enabled
                    if (!enabled) clearPendingNotificationMetadata()
                    showStatus(when {
                        localSessionRevokedForSafety && localSessionRevocationConfirmed -> "رضایت اعلان‌ها در سرور لغو شد و اعتبارنامه محلی حذف شد؛ برای استفاده دوباره رضایت تازه لازم است."
                        localSessionRevokedForSafety -> "رضایت اعلان‌ها در سرور لغو شد، اما حذف اعتبارنامه محلی تأیید نشد؛ قفل ایمنی این اجرا فعال است. تا رفع خطای ذخیره‌سازی برنامه را دوباره راه‌اندازی نکنید."
                        enabled -> "رضایت اعلان‌های انتخابی در سرور ثبت شد."
                        else -> "رضایت اعلان‌ها لغو شد."
                    })
                    if (pendingReport == null && !localSessionRevokedForSafety) refreshServerState()
                } else {
                    showStatus(when {
                        localSessionRevokedForSafety && localSessionRevocationConfirmed -> "اعتبارنامه محلی حذف شد؛ لغو سرور تأیید نشد. مالک باید مجوز اعلان را از پنل لغو کند."
                        localSessionRevokedForSafety -> "قفل ایمنی این اجرا فعال است، اما حذف اعتبارنامه محلی تأیید نشد؛ برنامه را دوباره راه‌اندازی نکنید و از مالک بخواهید مجوز اعلان را از پنل لغو کند."
                        enabled -> "فعال‌سازی کامل نشد؛ رضایت تا تأیید سرور غیرفعال می‌ماند."
                        else -> "دریافت اعلان‌ها فوراً در این گوشی متوقف شد؛ ثبت لغو در سرور در اولین اتصال دوباره تلاش می‌شود."
                    })
                }
                pendingReport?.let {
                    reportNotificationConsent(
                        it.enabled, it.permissionState, it.actionAt, it.credentialsOverride,
                        it.localSessionRevokedForSafety, it.localSessionRevocationConfirmed,
                    )
                }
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
                    check(prepareForNewEnrollment()) { "local_consent_reset_failed" }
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
                    showStatus(when {
                        result.exceptionOrNull()?.message == "local_consent_reset_failed" -> "ورود متوقف شد؛ پاک‌سازی امن رضایت یا صف محلی تأیید نشد و وضعیت اعتبارنامه قبلی نامطمئن است. برنامه را دوباره راه‌اندازی نکنید؛ پس از رفع خطای ذخیره‌سازی دوباره تلاش کنید."
                        else -> when (response?.status) {
                        401 -> "نام کاربری یا رمز عبور نادرست است، یا حساب مالک فعال نیست."
                        429 -> "تعداد تلاش‌های ورود زیاد است؛ کمی بعد دوباره تلاش کنید."
                        422 -> "مشخصات دستگاه برای ثبت اتصال معتبر نیست."
                        503 -> "ورود مستقیم فعلاً در سرور پیکربندی نشده است."
                        else -> "ورود ناموفق بود؛ اتصال قبلی ممکن است باقی باشد، اما جمع‌آوری تا پذیرش رضایت‌های تازه غیرفعال است."
                        }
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
            val localCollectionStateCleared = serverUnlinked && clearLocalCollectionState()
            val localCredentialsCleared = serverUnlinked && runCatching { checkNotNull(session).revokeLocal(); true }.getOrDefault(false)
            postToUi {
                unlinkButton.isEnabled = !serverUnlinked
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
                    showStatus(if (localCollectionStateCleared && localCredentialsCleared) "اتصال دستگاه لغو شد؛ صف اعلان، رضایت‌ها و انتخاب برنامه‌ها پاک و اعتبارنامه‌های محلی حذف شدند." else "سرور اتصال را لغو کرد و همگام‌سازی زمان‌بندی‌شده متوقف شد، اما پاک‌سازی کامل وضعیت محلی تأیید نشد. دریافت محلی غیرفعال شده است؛ برنامه را دوباره باز کنید و وضعیت دستگاه را بررسی کنید.")
                } else {
                    // A failed/ambiguous unlink must never destroy the only credentials that
                    // could let the user retry or inspect the server-side device state.
                    showStatus(when {
                        result.exceptionOrNull()?.message == "device_not_enrolled" -> "دریافت نشست دستگاه ممکن نشد؛ اعتبارنامه‌های ذخیره‌شده حفظ شدند. دوباره تلاش کنید."
                        response?.status == 429 -> "سرور موقتاً درخواست را محدود کرد؛ اعتبارنامه‌ها حفظ شدند. دوباره تلاش کنید."
                        result.isFailure -> "ارتباط با سرور برقرار نشد؛ اتصال و اعتبارنامه‌ها حفظ شدند. برای تلاش دوباره دکمه را بزنید."
                        else -> "سرور لغو اتصال را تأیید نکرد (HTTP ${response?.status ?: "نامشخص"})؛ اعتبارنامه‌ها حفظ شدند. دوباره تلاش کنید."
                    })
                }
            }
        }
    }
    /** Clear local collection intent and the durable notification outbox before unlink or a new enrollment. */
    @SuppressLint("ApplySharedPref")
    private fun clearLocalCollectionState(): Boolean = runCatching {
        DeviceCredentialOperationLock.onCollectionRevocationStarted()
        NotificationMetadataCaptureLock.withLock {
            val persisted = preferences.edit()
                .putBoolean("notification_account_paused", true)
                .putBoolean("device_health_local_consent_enabled", false)
                .putBoolean("device_health_consent_report_pending", false)
                .putBoolean("notification_consent_accepted", false)
                .putBoolean("notification_feature_enabled", false)
                .putBoolean("notification_activation_requested", false)
                .putBoolean("notification_consent_action_enabled", false)
                .putBoolean("notification_consent_report_pending", false)
                .putStringSet("notification_user_allowed_packages", emptySet())
                .putStringSet("notification_allowed_packages", emptySet())
                .putStringSet("notification_approved_packages", emptySet())
                .putLong("notification_gate_confirmed_at", 0L)
                .remove("device_health_consent_action_at")
                .remove("notification_consent_action_at")
                .commit()
            val queueCleared = runCatching { NotificationMetadataStore(this).use { it.clear() }; true }.getOrDefault(false)
            persisted && queueCleared
        }
    }.getOrDefault(false)

    private fun prepareForNewEnrollment(): Boolean {
        DeviceCredentialOperationLock.onNewEnrollmentStarted()
        val collectionStateCleared = clearLocalCollectionState()
        if (collectionStateCleared) return true
        // If durable consent/outbox reset fails, remove the prior credential family before aborting login.
        runCatching { DeviceCredentialStore(this).clear() }
        return false
    }

    private fun onHealthConsentChanged(enabled: Boolean, mirrorSwitch: Switch? = null) {
        if (healthConsentRevocationPreparationInFlight ||
            (healthConsentReportFlight.isInFlight() && (enabled || preferences.getBoolean("device_health_consent_report_pending", false)))) {
            mirrorSwitch?.isChecked = preferences.getBoolean("device_health_local_consent_enabled", false)
            return
        }
        if (!privacyNoticeVerified || preferences.getString("privacy_notice_version", null) != DevicePrivacyNoticePolicy.VERSION) {
            rendering = true
            healthSwitch.isChecked = deviceConsentEnabled
            rendering = false
            mirrorSwitch?.isChecked = deviceConsentEnabled
            return
        }
        if (enabled) {
            if (paused) { renderHealthConsent(false); mirrorSwitch?.isChecked = false; showStatus("ابتدا مکث همگام‌سازی این دستگاه را بردارید."); return }
            if (accountPaused) { renderHealthConsent(false); mirrorSwitch?.isChecked = false; showStatus("مکث سراسری حساب فعال است؛ ابتدا مالک باید جمع‌آوری را از پنل ادامه دهد."); return }
            AlertDialog.Builder(this)
                .setTitle("رضایت سلامت پایه دستگاه")
                .setMessage("فقط سازنده، مدل، نسخه Android و برنامه، درصد باتری و وضعیت شارژ خوانده و در صورت فعال بودن مجوز مالک ارسال می‌شود. هیچ داده‌ای پیش از فعال بودن هر دو مجوز خوانده یا ارسال نمی‌شود.")
                .setNegativeButton("انصراف") { _, _ -> renderHealthConsent(false); mirrorSwitch?.isChecked = false }
                .setPositiveButton("ثبت رضایت") { _, _ -> updateHealthConsent(true, Instant.now().toString(), mirrorSwitch) }
                .setOnCancelListener { renderHealthConsent(false); mirrorSwitch?.isChecked = false }
                .show()
        } else {
            val actionAt = Instant.now().toString()
            var persisted = false
            var reportGeneration = DeviceCredentialOperationLock.beginHealthCollectionRevocation {
                persisted = preferences.edit().putBoolean("device_health_local_consent_enabled", false)
                    .putBoolean("device_health_consent_report_pending", true)
                    .putString("device_health_consent_action_at", actionAt).commit()
            }
            renderHealthConsent(false)
            mirrorSwitch?.isChecked = false
            healthConsentRevocationPreparationInFlight = true
            healthSwitch.isEnabled = false
            io.execute {
                val credentialsBeforeWithdrawal = runCatching { session?.storedCredentialsForRevocation() }.getOrNull()
                val localSessionRevocationConfirmed = if (!persisted) {
                    val confirmed = failClosedLocalCollectionSession(
                        healthConsentActionAt = actionAt,
                        healthConsentReportPending = true,
                    )
                    // Fail-closed invalidates all older request generations; create the report
                    // generation only after that invalidation so the captured token can revoke.
                    reportGeneration = DeviceCredentialOperationLock.beginHealthCollectionRevocation {
                        preferences.edit().putBoolean("device_health_local_consent_enabled", false)
                            .putBoolean("device_health_consent_report_pending", true)
                            .putString("device_health_consent_action_at", actionAt).commit()
                    }
                    confirmed
                } else false
                postToUi {
                    healthConsentRevocationPreparationInFlight = false
                    updateHealthConsent(
                        false, actionAt, mirrorSwitch,
                        credentialsBeforeWithdrawal.takeIf { !persisted },
                        localSessionRevokedForSafety = !persisted,
                        localSessionRevocationConfirmed = localSessionRevocationConfirmed,
                        supersedeInFlight = true,
                        requestGeneration = reportGeneration,
                    )
                }
            }
        }
    }

    private fun updateHealthConsent(
        enabled: Boolean,
        actionAt: String,
        mirrorSwitch: Switch? = null,
        credentialsOverride: DeviceCredentials? = null,
        localSessionRevokedForSafety: Boolean = false,
        localSessionRevocationConfirmed: Boolean = false,
        supersedeInFlight: Boolean = false,
        requestGeneration: Long? = null,
    ) {
        if (healthConsentReportFlight.isInFlight() && !supersedeInFlight &&
            (enabled || preferences.getBoolean("device_health_consent_report_pending", false))) return
        var actionPersisted = true
        val actionGeneration = requestGeneration ?: if (enabled) {
            DeviceCredentialOperationLock.beginHealthConsentRequest {
                actionPersisted = preferences.edit().putString("device_health_consent_action_at", actionAt).commit()
            }
        } else {
            DeviceCredentialOperationLock.beginHealthCollectionRevocation {
                actionPersisted = preferences.edit().putBoolean("device_health_local_consent_enabled", false)
                    .putBoolean("device_health_consent_report_pending", true)
                    .putString("device_health_consent_action_at", actionAt).commit()
            }
        }
        if (!actionPersisted) {
            if (!enabled) {
                healthConsentReportFlight.clear()
                io.execute { failClosedLocalCollectionSession() }
            }
            renderHealthConsent(false)
            mirrorSwitch?.isChecked = false
            showStatus("ثبت زمان درخواست رضایت سلامت ممکن نشد؛ رضایت فعال نشد.")
            return
        }
        if (!isCurrentHealthConsentRequest(actionGeneration)) return
        val client = api ?: run {
            renderHealthConsent(if (enabled) false else false); mirrorSwitch?.isChecked = false
            showStatus(when {
                enabled -> "نشانی سرور تنظیم نشده است؛ رضایت فعال نشد."
                localSessionRevokedForSafety && localSessionRevocationConfirmed -> "اعتبارنامه محلی حذف شد؛ لغو سرور انجام نشد و مالک باید مجوز سلامت را از پنل لغو کند."
                localSessionRevokedForSafety -> "قفل ایمنی این اجرا فعال است، اما حذف اعتبارنامه محلی تأیید نشد؛ برنامه را دوباره راه‌اندازی نکنید و با مالک تماس بگیرید."
                else -> "جمع‌آوری سلامت فوراً روی گوشی متوقف شد؛ ثبت لغو پس از اتصال دوباره تلاش می‌شود."
            })
            return
        }
        healthConsentReportFlight.start(actionGeneration)
        healthSwitch.isEnabled = !enabled
        io.execute {
            val credentials = credentialsOverride ?: runCatching { session?.credentials() }.getOrNull()
            if (credentials == null) {
                postToUi {
                    if (!isCurrentHealthConsentRequest(actionGeneration)) {
                        if (healthConsentReportFlight.finishIfActive(actionGeneration)) {
                            healthSwitch.isEnabled = true
                        }
                        return@postToUi
                    }
                    healthConsentReportFlight.finishIfActive(actionGeneration)
                    healthSwitch.isEnabled = true
                    renderHealthConsent(false)
                    mirrorSwitch?.isChecked = false
                    showStatus(when {
                        enabled -> "ابتدا دستگاه را متصل کنید؛ رضایت فعال نشد."
                        localSessionRevokedForSafety && localSessionRevocationConfirmed -> "اعتبارنامه محلی حذف شد؛ لغو سرور هنوز تأیید نشده و مالک باید مجوز سلامت را از پنل لغو کند."
                        localSessionRevokedForSafety -> "قفل ایمنی این اجرا فعال است، اما حذف اعتبارنامه محلی تأیید نشد؛ برنامه را دوباره راه‌اندازی نکنید و با مالک تماس بگیرید."
                        else -> "جمع‌آوری سلامت روی گوشی متوقف شد؛ ثبت لغو پس از اتصال دوباره تلاش می‌شود."
                    })
                }
                return@execute
            }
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
                val expectedVersion = DeviceConsentStateVersionPolicy.expectedVersion(state.optLong("version", -1L))
                    ?: error("consent_state_version_unavailable")
                client.reportCapabilities(
                    credentials.accessToken, "device_health", enabled,
                    expectedVersion, acceptedConsentVersion, "not_required", actionAt,
                )
            }
            val response = outcome.getOrNull()
            val localStatePersistence: Boolean? = DeviceCredentialOperationLock.ifCurrentHealthConsentRequest(actionGeneration) {
                if (response?.status == 200) {
                    val saved = runCatching {
                        preferences.edit().putBoolean("device_health_local_consent_enabled", enabled)
                            .putBoolean("device_health_consent_report_pending", false)
                            .putString("device_health_consent_action_at", actionAt).commit()
                    }.getOrDefault(false)
                    if (saved && enabled) DeviceCredentialOperationLock.onExplicitHealthConsentPersisted(actionGeneration)
                    saved
                } else false
            }
            if (localStatePersistence == null) {
                postToUi {
                    if (healthConsentReportFlight.finishIfActive(actionGeneration)) {
                        healthSwitch.isEnabled = true
                        renderHealthConsent(false)
                        mirrorSwitch?.isChecked = preferences.getBoolean("device_health_local_consent_enabled", false)
                    }
                }
                return@execute
            }
            val localStatePersisted = localStatePersistence
            var reportGeneration = actionGeneration
            val localStateRevocationConfirmed = if (response?.status == 200 && !localStatePersisted) {
                val confirmed = failClosedLocalCollectionSession()
                reportGeneration = DeviceCredentialOperationLock.beginHealthCollectionRevocation {
                    preferences.edit().putBoolean("device_health_local_consent_enabled", false)
                        .putBoolean("device_health_consent_report_pending", true)
                        .putString("device_health_consent_action_at", actionAt).commit()
                }
                confirmed
            } else false
            postToUi {
                if (!isCurrentHealthConsentRequest(reportGeneration)) {
                    if (healthConsentReportFlight.finishIfActive(actionGeneration)) {
                        healthSwitch.isEnabled = true
                    }
                    return@postToUi
                }
                healthConsentReportFlight.finishIfActive(actionGeneration)
                healthSwitch.isEnabled = true
                if (response?.status == 200) {
                    if (!localStatePersisted) {
                        renderHealthConsent(false)
                        mirrorSwitch?.isChecked = false
                        updateHealthConsent(
                            false, actionAt, mirrorSwitch, credentials,
                            localSessionRevokedForSafety = true,
                            localSessionRevocationConfirmed = localStateRevocationConfirmed,
                            supersedeInFlight = true,
                            requestGeneration = reportGeneration,
                        )
                        return@postToUi
                    }
                    mirrorSwitch?.isChecked = enabled
                    showStatus(when {
                        localSessionRevokedForSafety && localSessionRevocationConfirmed -> "رضایت دستگاه در سرور لغو شد و اعتبارنامه محلی حذف شد؛ برای استفاده دوباره رضایت تازه لازم است."
                        localSessionRevokedForSafety -> "رضایت دستگاه در سرور لغو شد، اما حذف اعتبارنامه محلی تأیید نشد؛ قفل ایمنی این اجرا فعال است. تا رفع خطای ذخیره‌سازی برنامه را دوباره راه‌اندازی نکنید."
                        enabled -> "رضایت دستگاه در سرور ثبت شد."
                        else -> "رضایت دستگاه در سرور لغو شد."
                    })
                    if (!localSessionRevokedForSafety) refreshServerState()
                } else {
                    if (enabled) preferences.edit().putBoolean("device_health_local_consent_enabled", false).apply()
                    renderHealthConsent(false)
                    mirrorSwitch?.isChecked = false
                    showStatus(when {
                        localSessionRevokedForSafety && localSessionRevocationConfirmed -> "اعتبارنامه محلی حذف شد؛ لغو سرور تأیید نشد. مالک باید مجوز سلامت را از پنل لغو کند."
                        localSessionRevokedForSafety -> "قفل ایمنی این اجرا فعال است، اما حذف اعتبارنامه محلی تأیید نشد؛ برنامه را دوباره راه‌اندازی نکنید و از مالک بخواهید مجوز سلامت را از پنل لغو کند."
                        outcome.exceptionOrNull()?.message == "consent_version_unavailable" -> "نسخه معتبر رضایت از سرور دریافت نشد؛ تغییر رضایت انجام نشد."
                        outcome.exceptionOrNull()?.message == "consent_state_version_unavailable" -> "نسخه وضعیت رضایت از سرور دریافت نشد؛ تغییر انجام نشد."
                        outcome.exceptionOrNull()?.message == "owner_grant_missing" -> "مجوز مالک برای سلامت دستگاه هنوز فعال نشده است."
                        response?.status == 409 -> "وضعیت مجوز تغییر کرده؛ دوباره همگام‌سازی کنید."
                        response?.status == 403 -> "سرور مجوز مالک را نپذیرفت؛ جمع‌آوری فعال نشد."
                        else -> if (enabled) "ثبت رضایت در سرور ناموفق بود؛ جمع‌آوری سلامت فعال نشد." else "جمع‌آوری سلامت فوراً متوقف شد؛ ثبت لغو در اولین اتصال دوباره تلاش می‌شود."
                    })
                }
            }
        }
    }

    private fun isCurrentHealthConsentRequest(generation: Long): Boolean =
        DeviceCredentialOperationLock.isCurrentHealthConsentRequest(generation)

    /** A failed local consent write must not leave a usable session that can collect after restart. */
    private fun failClosedLocalCollectionSession(
        healthConsentActionAt: String? = null,
        healthConsentReportPending: Boolean = false,
        notificationConsentActionAt: String? = null,
        notificationConsentReportPending: Boolean = false,
    ): Boolean {
        DeviceCredentialOperationLock.onCollectionRevocationStarted()
        cancelScheduledSync()
        val localSessionRevoked = NotificationMetadataCaptureLock.withLock {
            val editor = preferences.edit()
                .putBoolean("global_paused", true)
                .putBoolean("notification_account_paused", true)
                .putBoolean("device_health_local_consent_enabled", false)
                .putBoolean("device_health_consent_report_pending", healthConsentReportPending)
                .putBoolean("notification_consent_accepted", false)
                .putBoolean("notification_feature_enabled", false)
                .putBoolean("notification_activation_requested", false)
                .putBoolean("notification_consent_report_pending", notificationConsentReportPending)
                .putBoolean("notification_consent_action_enabled", false)
                .putLong("notification_gate_confirmed_at", 0L)
            healthConsentActionAt?.let { editor.putString("device_health_consent_action_at", it) }
            notificationConsentActionAt?.let { editor.putString("notification_consent_action_at", it) }
            editor.apply()
            val queueCleared = runCatching { NotificationMetadataStore(this).use { it.clear() }; true }.getOrDefault(false)
            val credentialsCleared = runCatching { DeviceCredentialStore(this).clear(); true }.getOrDefault(false)
            queueCleared && credentialsCleared
        }
        postToUi {
            accountPaused = true
            deviceProfileActive = false
            ownerGrantEnabled = false
            deviceConsentEnabled = false
            deviceHealthOsPermissionState = "unknown"
            latestVersion = 0L
            renderHealthConsent(false)
            updatePauseUi()
        }
        return localSessionRevoked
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
            val shouldCancelSync = DeviceHealthRefreshFailurePolicy.shouldCancelScheduledSync(
                hasCredentials = runCatching { store.read() != null }.getOrDefault(false),
                refreshUncertain = runCatching { store.isRefreshUncertain() }.getOrDefault(true),
            )
            postToUi {
                if (result == null) {
                    latestCapabilitiesBody = null
                    preferences.edit().putLong("notification_gate_confirmed_at", 0L).apply()
                    clearPendingNotificationMetadata()
                    accountPaused = true
                    unlinkButton.isEnabled = true
                    ownerGrantEnabled = false
                    deviceConsentEnabled = false
                    deviceProfileActive = false
                    deviceHealthOsPermissionState = "unknown"
                    renderHealthConsent(false)
                    if (shouldCancelSync) cancelScheduledSync()
                    profileStatus.text = when {
                        preferences.getString("privacy_notice_version", null) != DevicePrivacyNoticePolicy.VERSION -> "برای ادامه، نسخه جدید اطلاعیه حریم خصوصی را بخوانید و بپذیرید."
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
                    DeviceCredentialOperationLock.onNotificationCollectionRevocationStarted()
                    val pausePersisted = preferences.edit().putBoolean("notification_account_paused", true)
                        .putLong("notification_gate_confirmed_at", 0L).commit()
                    io.execute {
                        val cleared = runCatching { NotificationMetadataCaptureLock.withLock {
                            val saved = preferences.edit().putBoolean("notification_account_paused", true)
                                .putLong("notification_gate_confirmed_at", 0L).commit()
                            val queueCleared = runCatching { NotificationMetadataStore(this).use { it.clear() }; true }.getOrDefault(false)
                            saved && queueCleared
                        } }.getOrDefault(false)
                        if (!pausePersisted || !cleared) failClosedLocalCollectionSession()
                    }
                } else preferences.edit().putBoolean("notification_account_paused", false).apply()
                unlinkButton.isEnabled = true
                deviceProfileActive = profile.optString("status") == "active"
                profileStatus.text = getString(R.string.device_profile_status, profile.optString("label", "بدون نام"), profile.optString("id"), localizedDeviceStatus(profile.optString("status")))
                val state = runCatching { findHealthState(capsBody) }.getOrNull()
                if (state == null) {
                    ownerGrantEnabled = false; deviceConsentEnabled = false; latestVersion = 0L; deviceHealthOsPermissionState = "unknown"
                    capabilityStatus.text = "وضعیت سلامت در سرور موجود نیست؛ جمع‌آوری غیرفعال است."
                } else {
                    ownerGrantEnabled = state.optBoolean("ownerGrantEnabled", false)
                    val consentVersion = state.optString("consentVersion").takeIf { it.isNotBlank() && it != "null" }
                    val acceptedConsentVersion = state.optString("acceptedConsentVersion").takeIf { it.isNotBlank() && it != "null" }
                    deviceConsentEnabled = state.optBoolean("enabled", false) && state.optString("state") == "enabled" &&
                        DeviceHealthConsentStatePolicy.isCurrent(consentVersion, acceptedConsentVersion,
                            state.optBoolean("privacyNoticeCurrent", false))
                    deviceHealthOsPermissionState = state.optString("osPermissionState", "unknown")
                    latestVersion = state.optLong("version", 0L)
                    capabilityStatus.text = getString(R.string.device_capability_status, getString(if (ownerGrantEnabled) R.string.status_enabled else R.string.status_disabled), getString(if (deviceConsentEnabled) R.string.status_enabled else R.string.status_disabled), localizedCapabilityState(state.optString("state")))
                }
                refreshDeviceStatus()
                renderHealthConsent(deviceConsentEnabled)
                val notificationState = runCatching { findCapabilityState(capsBody, "selected_notification_metadata") }.getOrNull()
                val notificationConsentExpired = invalidateExpiredNotificationConsent()
                if (!notificationConsentExpired && !accountPaused && notificationState != null &&
                    (!notificationState.optBoolean("ownerGrantEnabled", false) || !notificationState.optBoolean("consentEnabled", false) ||
                        !notificationState.optBoolean("privacyNoticeCurrent", false))) {
                    DeviceCredentialOperationLock.onNotificationCollectionRevocationStarted()
                    val consentPersisted = preferences.edit().putBoolean("notification_consent_accepted", false)
                        .putBoolean("notification_feature_enabled", false)
                        .putBoolean("notification_activation_requested", false)
                        .putBoolean("notification_consent_report_pending", false)
                        .putBoolean("notification_consent_action_enabled", false)
                        .putLong("notification_gate_confirmed_at", 0L).commit()
                    io.execute {
                        val cleared = runCatching { NotificationMetadataCaptureLock.withLock {
                            val saved = preferences.edit().putBoolean("notification_consent_accepted", false)
                                .putBoolean("notification_feature_enabled", false)
                                .putBoolean("notification_activation_requested", false)
                                .putBoolean("notification_consent_report_pending", false)
                                .putBoolean("notification_consent_action_enabled", false)
                                .putLong("notification_gate_confirmed_at", 0L).commit()
                            val queueCleared = runCatching { NotificationMetadataStore(this).use { it.clear() }; true }.getOrDefault(false)
                            saved && queueCleared
                        } }.getOrDefault(false)
                        if (!consentPersisted || !cleared) failClosedLocalCollectionSession()
                    }
                }
                val notificationReady = !DeviceCredentialOperationLock.notificationCollectionRevokedInProcess && !paused && !accountPaused && deviceProfileActive &&
                    preferences.getBoolean("notification_feature_enabled", false) && NotificationAccessState.isGranted(this) &&
                    notificationState?.optBoolean("ownerGrantEnabled", false) == true &&
                    notificationState.optBoolean("enabled", false) && notificationState.optString("state") == "enabled"
                if (notificationReady) preferences.edit().putLong("notification_gate_confirmed_at", System.currentTimeMillis()).apply()
                else {
                    preferences.edit().putLong("notification_gate_confirmed_at", 0L).apply()
                    io.execute { runCatching { NotificationMetadataCaptureLock.withLock {
                        NotificationMetadataStore(this).use { it.clear() }
                    } }.onFailure { failClosedLocalCollectionSession() } }
                }
                if (notificationConsentExpired) {
                    notificationStatus.text = "نسخه رضایت یا اطلاعیه حریم خصوصی اعلان‌ها تغییر کرده است؛ دریافت متوقف شد. برای ادامه باید متن جاری را بپذیرید و رضایت تازه ثبت کنید."
                    notificationButton.text = "ثبت رضایت تازه"
                }
                val localHealthConsent = !DeviceCredentialOperationLock.healthCollectionRevokedInProcess && preferences.getBoolean("device_health_local_consent_enabled", false) &&
                    !preferences.getBoolean("device_health_consent_report_pending", false)
                if (preferences.getBoolean("device_health_consent_report_pending", false)) {
                    val actionAt = preferences.getString("device_health_consent_action_at", null) ?: Instant.now().toString()
                    updateHealthConsent(false, actionAt)
                } else if (deviceConsentEnabled && !localHealthConsent) {
                    val actionAt = Instant.now().toString()
                    updateHealthConsent(false, actionAt)
                } else if (!deviceConsentEnabled && localHealthConsent) {
                    val actionAt = Instant.now().toString()
                    updateHealthConsent(false, actionAt)
                }
                reconcileNotificationPermission()
                val healthReady = !DeviceCredentialOperationLock.healthCollectionRevokedInProcess && !paused && !accountPaused && deviceProfileActive && ownerGrantEnabled && deviceConsentEnabled &&
                    preferences.getBoolean("device_health_local_consent_enabled", false) && !preferences.getBoolean("device_health_consent_report_pending", false) && deviceHealthOsPermissionState == "not_required"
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
                check(!DeviceCredentialOperationLock.healthCollectionRevokedInProcess) { "consent_gate_closed" }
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
                check(!DeviceCredentialOperationLock.healthCollectionRevokedInProcess && preferences.getBoolean("device_health_local_consent_enabled", false) &&
                    !preferences.getBoolean("device_health_consent_report_pending", false)) { "consent_gate_closed" }
                val state = findHealthState(caps.body)
                val allowed = DeviceHealthSyncPolicy.canTransmit(
                    preferences.getBoolean("global_paused", true), state.optBoolean("ownerGrantEnabled", false),
                    state.optBoolean("enabled", false), state.optString("state"), state.optString("osPermissionState"),
                )
                check(allowed) { "consent_gate_closed" }
                // Re-fetch the server gate immediately before reading the battery.
                check(!preferences.getBoolean("global_paused", true)) { "consent_gate_closed" }
                check(DeviceCapabilityTransmitGate.allows(client.readCapabilities(credentials.accessToken), "device_health")) { "consent_gate_closed" }
                check(!DeviceCredentialOperationLock.healthCollectionRevokedInProcess && preferences.getBoolean("device_health_local_consent_enabled", false) &&
                    !preferences.getBoolean("device_health_consent_report_pending", false)) { "consent_gate_closed" }
                val health = DeviceHealthReader.read(this)
                check(!DeviceCredentialOperationLock.healthCollectionRevokedInProcess && !preferences.getBoolean("global_paused", true) && preferences.getBoolean("device_health_local_consent_enabled", false) &&
                    !preferences.getBoolean("device_health_consent_report_pending", false)) { "consent_gate_closed" }
                val sequence = preferences.getLong("heartbeat_sequence", 0L) + 1L
                check(preferences.edit().putLong("heartbeat_sequence", sequence).commit())
                check(!DeviceCredentialOperationLock.healthCollectionRevokedInProcess && !preferences.getBoolean("global_paused", true) && preferences.getBoolean("device_health_local_consent_enabled", false) &&
                    !preferences.getBoolean("device_health_consent_report_pending", false)) { "consent_gate_closed" }
                val sent = client.heartbeat(credentials.accessToken, sequence, health.batteryPercent, health.charging, DeviceInfoReader.read(this))
                check(sent.status == 202) { "heartbeat_rejected" }
                preferences.edit().putString("last_sync_at", Instant.now().toString()).apply()
                "همگام‌سازی سلامت دستگاه با موفقیت انجام شد."
            }
            postToUi {
                syncButton.isEnabled = !DeviceCredentialOperationLock.healthCollectionRevokedInProcess && !paused && !accountPaused && deviceProfileActive && ownerGrantEnabled && deviceConsentEnabled &&
                    preferences.getBoolean("device_health_local_consent_enabled", false) && !preferences.getBoolean("device_health_consent_report_pending", false) && deviceHealthOsPermissionState == "not_required"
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
        "expired" -> "رضایت منقضی؛ ثبت رضایت تازه لازم است"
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
        val locallyEnabled = !DeviceCredentialOperationLock.healthCollectionRevokedInProcess && preferences.getBoolean("device_health_local_consent_enabled", false) &&
            !preferences.getBoolean("device_health_consent_report_pending", false)
        rendering = true
        healthSwitch.isChecked = enabled && locallyEnabled
        healthSwitch.isEnabled = (!paused && !accountPaused) || locallyEnabled
        rendering = false
    }

    private fun updatePauseUi() {
        if (!::pauseButton.isInitialized) return
        pauseButton.text = if (paused) "ادامه همگام‌سازی این دستگاه" else "مکث همگام‌سازی این دستگاه"
        if (::syncButton.isInitialized) syncButton.isEnabled = !DeviceCredentialOperationLock.healthCollectionRevokedInProcess && !paused && !accountPaused && deviceProfileActive && ownerGrantEnabled && deviceConsentEnabled &&
            preferences.getBoolean("device_health_local_consent_enabled", false) && !preferences.getBoolean("device_health_consent_report_pending", false) && deviceHealthOsPermissionState == "not_required"
        renderHealthConsent(deviceConsentEnabled)
        if (paused) activityStatus.text = "مکث محلی این دستگاه روشن است؛ هیچ داده‌ای خوانده یا ارسال نمی‌شود."
        else if (accountPaused) activityStatus.text = "مکث سراسری حساب فعال است؛ سرور دریافت داده از همه دستگاه‌ها را مسدود کرده است."
    }

    private fun cancelScheduledSync() {
        runCatching { DeviceHealthSyncScheduler.cancel(this) }
    }

    private fun clearPendingNotificationMetadata() {
        NotificationMetadataCaptureLock.executeAsync(io) {
            val cleared = runCatching { NotificationMetadataStore(this).use { it.clear() }; true }.getOrDefault(false)
            if (!cleared) failClosedLocalCollectionSession()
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
        val battery = if (!paused && !accountPaused && deviceProfileActive && ownerGrantEnabled && deviceConsentEnabled &&
            preferences.getBoolean("device_health_local_consent_enabled", false) && !preferences.getBoolean("device_health_consent_report_pending", false) && deviceHealthOsPermissionState == "not_required") {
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

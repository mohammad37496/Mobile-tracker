# Logical data model

This logical model is implemented by additive migrations 0001 through 0018 in the PostgreSQL `devicecontrol` schema. SQL repository operations are implemented in `server/db/postgres-repository.mjs` and `server/db/data-request-repository.mjs`. Migration 0011 adds nullable base-device metadata to each battery snapshot so the owner can review changes over the 30-day history window; pre-migration snapshots intentionally remain NULL rather than receiving misleading backfilled metadata.

The Mobile Tracker Android client and dashboard use `device_health` and the opt-in `selected_notification_metadata` capability. Notification rows contain only package identity, category, event time, opaque-key hash and active/removed status; no title/text/extras are stored. Location, installed-app and file entities below are inherited legacy backend/schema modules, not current product features. Android collection actions and location permissions have been removed, and the product HTTP route registry disables their API surface.

## Entities

| Entity | Key fields | Relationships / constraints |
|---|---|---|
| Account | `id`, `status`, `created_at`, `deleted_at` | Root owner boundary |
| Account collection pause | `collection_paused_at`, `collection_pause_updated_at`, `collection_pause_version`, `collection_pause_actor_id` | Optimistic versioned owner pause/resume; every transition is audited; account deletion also blocks collection and clears the actor reference |
| AccountMember | `account_id`, `user_id`, `role`, `created_at` | Unique `(account_id,user_id)`; roles are owner/admin/reader; no implicit cross-account access |
| Device | `id`, `account_id`, `installation_id`, `manufacturer`, `model`, `android_sdk`, `app_version`, `status`, `credential_generation`, `last_event_sequence`, `last_seen_at` | Unique installation identity within account; status active/revoked/deleted; sequence update is atomic |
| DeviceCredentialFamily | `id`, `device_id`, `generation`, `status`, `created_at`, `revoked_at` | At most one active family per device; re-enrollment revokes older families; device revocation increments `credential_generation` |
| DeviceCredential | `id`, `family_id`, `device_id`, `generation`, `access_token_hash`, `refresh_token_hash`, `access_expires_at`, `refresh_expires_at`, `rotated_at`, `revoked_at` | Opaque random tokens; store only SHA-256 hashes; retain rotated refresh hashes until family expiry to detect replay |
| EnrollmentChallenge | `id`, `account_id`, `challenge_hash`, `approval_code_verifier`, `expires_at`, `consumed_at`, `attempt_count`, `locked_at` | Single-use, 15-minute lifetime, maximum 5 failed code attempts; approval-code verifier is HMAC keyed by the high-entropy challenge secret so a DB-only leak does not permit offline 8-digit brute force; counter/consume must be atomic |
| CapabilityGrant | `id`, `device_id`, `capability`, `enabled`, `grant_version`, `granted_by_user_id`, `granted_at`, `revoked_at` | Unique `(device_id,capability)`; owner-side server grant, separate from device consent and OS permission |
| DeviceConsentReceipt | `id`, `device_id`, `capability`, `consent_version`, `enabled`, `state_version`, `user_action_at`, `received_at` | Latest explicit local consent receipt; enabling requires current server grant and accepted consent version; disable always allowed |
| DevicePermissionState | `device_id`, `permission_key`, `state`, `observed_at` | Untrusted client observation for UI/diagnostics only; not proof of OS permission |
| DeviceSnapshot | `id`, `device_id`, `observed_at`, `received_at`, `battery_percent`, `charging`, `manufacturer`, `model`, `android_version`, `android_sdk`, `app_version` | Server receive time is authoritative for 30-day retention; only the approved heartbeat fields are written. Legacy nullable `network_transport`/`app_health` columns remain for compatibility and new rows set both to NULL |
| InstalledAppSnapshot (legacy) | `id`, `device_id`, `sequence`, `captured_at`, `received_at` | No active HTTP collection or read route. Legacy tables/repository code remain; the current worker retention path still preserves the latest old snapshot. Existing rows require a separately approved purge after a verified backup; no new API collection is exposed |
| InstalledAppRecord (legacy) | `snapshot_id`, `package_name`, `label`, `version_name`, `version_code`, `system_app` | Out of product scope; no active product API or dashboard view. Do not treat legacy table existence as permission to collect |
| LocationSample (legacy) | `id`, `device_id`, `latitude`, `longitude`, `accuracy_m`, `observed_at`, `received_at` | Out of product scope; no active product API or Android permission. Legacy schema cleanup/purge remains subject to backup and owner authorization |
| NotificationAppAllowlist | `id`, `device_id`, `package_name`, `enabled`, `allowlist_version`, `updated_by_user_id`, `updated_at` | Owner-selected packages only; empty list disables collection; no notification content |
| NotificationMetadataEvent | `id`, `device_id`, `event_id`, `sequence`, `package_name`, `category`, `posted_at`, `received_at` | Unique `(device_id,event_id)`; package must be on current owner allowlist; no title, text, sender, attachment or raw extras |
| UploadIntent | `id`, `account_id`, `device_id`, `capability_grant_id`, `object_key`, `method`, `expected_size`, `expected_mime`, `expected_sha256`, `expires_at`, `consumed_at` | Single-use DB completion; presigned PUT may be reused until expiry, so deletion waits through expiry + 60s; all source/quarantine versions are cleaned |
| UserFile | `id`, `device_id`, `object_key`, `object_version_id`, `display_name`, `mime_type`, `size_bytes`, `sha256`, `scan_status`, `scanner_version`, `scanned_at`, `created_at`, `deleted_at` | Created only after server verifies actual object bytes against a live upload intent and malware scan is clean; persist the immutable storage version inspected at completion so later overwrites cannot change the registered file; object key is never client-controlled |
| DeviceEvent | `id`, `device_id`, `event_id`, `sequence`, `event_type`, `capability`, `occurred_at`, `received_at`, `safe_metadata` | Unique `(device_id,event_id)` plus atomic per-device sequence advancement; server-received retention is 90 days; metadata allowlist, no private payload |
| SecurityAuditEvent | `id`, `account_id`, `actor_type`, `actor_id`, `action`, `target_type`, `target_id`, `outcome`, `created_at` | No secrets, coordinates, file contents or notification content in audit metadata |
| DataRequest | `id`, `account_id`, `request_type`, `status`, `requested_at`, `completed_at` | Export/deletion request; accepted requests remain pending until a worker commits completion |
| DataRequestJob | `id`, `data_request_id`, `account_id`, `job_type`, `status`, `attempts`, `available_at`, `locked_at`, `locked_by`, `last_error_code` | Durable PostgreSQL queue; unique request binding, `FOR UPDATE SKIP LOCKED` claim, expiring leases, bounded retry and audit trail |
| DataRequestArtifact | `data_request_id`, `account_id`, `payload`, `expires_at` | Private owner-scoped JSON export; available for seven days; never includes bearer tokens or credential hashes |

## Data ownership

- Every device-owned record carries or is unambiguously joined to `account_id` through `device_id`.
- Every read/write query is scoped to the authenticated account and, for device credentials, exact device ID.
- Never trust an `account_id`, `device_id`, role or capability supplied in a request body as authority.
- Deletion is an explicit, audited worker workflow. It preserves redacted audit history and refuses to complete while any consumed or unconsumed upload URL remains valid or any primary/quarantine object version still needs cleanup. Deleted file metadata can be purged only after every version for its private object key has been deleted.

## Account-member authorization matrix

| Role | Allowed actions |
|---|---|
| owner | Enroll/revoke devices, grant/revoke `device_health`, view account-owned device/battery/metadata history, request export/deletion; member-management endpoints are not implemented |
| admin | View devices, capability states and safe event summaries; no enrollment, grants/revocation, file access or export/delete |
| reader | Read device status and safe event summaries only; no grants, revocation, file access, location history or destructive actions |

Every repository method must receive the authenticated account principal and include account ownership in the query predicate. Roles and IDs from request bodies are never authorization inputs.

## Enforced retention defaults

| Data | Proposed default |
|---|---|
| Heartbeat/current health | Keep latest snapshot per device; older snapshots 30 days from server receipt |
| Device events | 90 days from server receipt |
| Location samples | 7 days, only while explicitly enabled |
| Notification metadata | 30 days, only for owner-selected apps |
| Installed-app inventory | Latest snapshot; prior snapshot history at most 30 days |
| Selected-file objects | Until user deletes or unlinks device; review expiry policy before launch |
| Security audit metadata | Retain; redact actor/target identifiers and metadata on account deletion |
| Enrollment challenges | Valid for 15 minutes; physically remove 30 days after expiry |
| Revoked credentials | Retain non-secret revocation tombstone for replay prevention |
| Export artifacts | 7 days |
| Rate-limit buckets | Until bucket expiry |
| Upload intents and quarantine copies | Remove after signed PUT expiry plus 60 seconds |

The worker performs physical cleanup. API reads and export snapshots enforce the same data windows while cleanup is pending. The worker must be deployed and monitored for physical deletion; provider-managed backups require a separate deployment retention policy.

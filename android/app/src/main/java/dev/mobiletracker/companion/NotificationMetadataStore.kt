package dev.mobiletracker.companion

import android.content.ContentValues
import android.content.Context
import android.database.sqlite.SQLiteDatabase
import android.database.sqlite.SQLiteOpenHelper
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.util.UUID

/** Durable, bounded outbox. Only allowlisted metadata fields are persisted. */
internal class NotificationMetadataStore(context: Context) : SQLiteOpenHelper(context, "notification-metadata.db", null, 1), java.io.Closeable {
    /** SQLiteOpenHelper exposes close(), but does not implement Closeable; Kotlin use{} requires it. */
    override fun close() {
        super.close()
    }

    override fun onCreate(db: SQLiteDatabase) {
        db.execSQL("CREATE TABLE sequence_state(id INTEGER PRIMARY KEY CHECK(id=1), value INTEGER NOT NULL)")
        db.execSQL("INSERT INTO sequence_state(id,value) VALUES(1,0)")
        db.execSQL("""CREATE TABLE pending_events(
            event_id TEXT PRIMARY KEY, sequence INTEGER NOT NULL UNIQUE, package_name TEXT NOT NULL,
            app_label TEXT NOT NULL, category TEXT NOT NULL, posted_at TEXT NOT NULL,
            notification_key_hash TEXT NOT NULL, status TEXT NOT NULL CHECK(status IN ('active','removed'))
        )""")
        db.execSQL("CREATE INDEX pending_events_sequence_idx ON pending_events(sequence)")
    }

    override fun onUpgrade(db: SQLiteDatabase, oldVersion: Int, newVersion: Int) = Unit

    fun enqueue(packageName: String, appLabel: String, category: String, postedAt: String, keyHash: String, status: String): JSONObject? {
        if (status !in setOf("active", "removed") || !keyHash.matches(Regex("[0-9a-f]{64}"))) return null
        val now = System.currentTimeMillis()
        val postedAtMillis = runCatching { Instant.parse(postedAt).toEpochMilli() }.getOrNull() ?: return null
        if (!NotificationMetadataPolicy.isWithinRetention(postedAtMillis, now)) return null
        val db = writableDatabase
        db.beginTransaction()
        try {
            pruneExpired(db, now)
            val sequence = db.rawQuery("SELECT value FROM sequence_state WHERE id=1", null).use { if (it.moveToFirst()) it.getLong(0) + 1 else 1L }
            db.execSQL("UPDATE sequence_state SET value=? WHERE id=1", arrayOf(sequence))
            val eventId = UUID.randomUUID().toString()
            val values = ContentValues().apply {
                put("event_id", eventId); put("sequence", sequence); put("package_name", packageName)
                put("app_label", NotificationMetadataPolicy.safeAppLabel(appLabel)); put("category", category)
                put("posted_at", postedAt); put("notification_key_hash", keyHash); put("status", status)
            }
            db.insertOrThrow("pending_events", null, values)
            db.execSQL("DELETE FROM pending_events WHERE sequence NOT IN (SELECT sequence FROM pending_events ORDER BY sequence DESC LIMIT 1000)")
            db.setTransactionSuccessful()
            return JSONObject().put("eventId", eventId).put("sequence", sequence).put("packageName", packageName)
                .put("appLabel", NotificationMetadataPolicy.safeAppLabel(appLabel)).put("category", category)
                .put("postedAt", postedAt).put("notificationKeyHash", keyHash).put("status", status)
        } finally { db.endTransaction() }
    }

    fun pending(limit: Int = 100): JSONArray {
        val result = JSONArray()
        val db = writableDatabase
        db.beginTransaction()
        try {
            pruneExpired(db, System.currentTimeMillis())
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
        db.rawQuery("SELECT event_id,sequence,package_name,app_label,category,posted_at,notification_key_hash,status FROM pending_events ORDER BY sequence LIMIT ?", arrayOf(limit.coerceIn(1, 100).toString())).use { cursor ->
            while (cursor.moveToNext()) result.put(JSONObject().put("eventId", cursor.getString(0)).put("sequence", cursor.getLong(1))
                .put("packageName", cursor.getString(2)).put("appLabel", cursor.getString(3)).put("category", cursor.getString(4))
                .put("postedAt", cursor.getString(5)).put("notificationKeyHash", cursor.getString(6)).put("status", cursor.getString(7)))
        }
        return result
    }

    fun acknowledge(events: JSONArray) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            for (index in 0 until events.length()) {
                val id = events.optJSONObject(index)?.optString("eventId") ?: continue
                db.delete("pending_events", "event_id=?", arrayOf(id))
            }
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }

    fun discardNotAllowed(allowedPackages: Set<String>) {
        val db = writableDatabase
        db.beginTransaction()
        try {
            if (allowedPackages.isEmpty()) db.delete("pending_events", null, null)
            else {
                val placeholders = allowedPackages.joinToString(",") { "?" }
                db.delete("pending_events", "package_name NOT IN ($placeholders)", allowedPackages.toTypedArray())
            }
            db.setTransactionSuccessful()
        } finally { db.endTransaction() }
    }

    fun clear() { writableDatabase.delete("pending_events", null, null) }

    private fun pruneExpired(db: SQLiteDatabase, nowMillis: Long) {
        val cutoff = Instant.ofEpochMilli(nowMillis - NotificationMetadataPolicy.MAX_PENDING_AGE_MS).toString()
        db.delete("pending_events", "julianday(posted_at) < julianday(?)", arrayOf(cutoff))
    }
}

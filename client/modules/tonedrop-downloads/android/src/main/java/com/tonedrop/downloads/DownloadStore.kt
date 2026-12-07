package com.tonedrop.downloads

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.net.URI
import java.util.UUID

internal object DownloadStore {
  private const val STORE = "tonedrop_native_downloads"
  private const val JOBS = "jobs"
  private const val LIMIT = "concurrency"
  val runningStages = setOf("initializing", "retrieving", "serverQueued", "converting", "downloading", "waiting", "verifying", "saving")
  val terminalStages = setOf("completed", "failed", "cancelled")
  @Volatile var onChange: (() -> Unit)? = null

  private fun prefs(context: Context) = context.getSharedPreferences(STORE, Context.MODE_PRIVATE)

  @Synchronized fun list(context: Context): List<JSONObject> {
    val array = JSONArray(prefs(context).getString(JOBS, "[]") ?: "[]")
    return (0 until array.length()).mapNotNull(array::optJSONObject)
  }

  fun get(context: Context, id: String): JSONObject? = list(context).find { it.optString("id") == id }
  fun limit(context: Context): Int = prefs(context).getInt(LIMIT, 2)

  fun setLimit(context: Context, limit: Int) {
    check(prefs(context).edit().putInt(LIMIT, limit.coerceIn(1, 3)).commit())
    onChange?.invoke()
  }

  private fun save(context: Context, jobs: List<JSONObject>) {
    check(prefs(context).edit().putString(JOBS, JSONArray(jobs).toString()).commit()) {
      "Could not persist downloads. Check device storage."
    }
    onChange?.invoke()
  }

  @Synchronized fun enqueue(context: Context, payload: String): Int {
    val requested = JSONArray(payload)
    require(requested.length() in 1..100) { "Choose between 1 and 100 downloads." }
    val jobs = list(context).toMutableList()
    var added = 0
    var priorityIndex = 0
    for (index in 0 until requested.length()) {
      val job = requested.getJSONObject(index)
      val baseUrl = URI(job.getString("apiBase"))
      require(baseUrl.scheme in setOf("http", "https") && baseUrl.host != null && baseUrl.userInfo == null) { "Invalid server address." }
      require(job.getString("format") in setOf("mp3", "mp4", "jpg", "png", "image")) { "Unsupported download format." }
      val key = job.getString("mediaKey")
      val allowDuplicate = job.optBoolean("allowDuplicate", false)
      val existing = jobs.filter { it.optString("mediaKey") == key }
      val hasActiveOrCompleted = existing.any { it.optString("status") !in setOf("failed", "cancelled") }
      if (hasActiveOrCompleted && !allowDuplicate) continue

      // Replace previous failed/cancelled entries for the same mediaKey so retries/re-queues stay clean.
      if (!allowDuplicate) {
        jobs.removeAll { it.optString("mediaKey") == key && it.optString("status") in setOf("failed", "cancelled") }
      }
      job.remove("allowDuplicate")
      val id = UUID.randomUUID().toString()
      job.put("id", id).put("serverId", id).put("status", "queued")
        .put("notificationId", id.hashCode() and 0x3fffffff)
        .put("addedAt", System.currentTimeMillis()).put("bytes", 0L)
      if (job.optBoolean("priority")) jobs.add(priorityIndex++, job) else jobs.add(job)
      added++
    }
    if (added > 0) save(context, jobs)
    return added
  }

  @Synchronized fun update(context: Context, id: String, change: (JSONObject) -> Unit): JSONObject? {
    val jobs = list(context)
    val job = jobs.find { it.optString("id") == id } ?: return null
    change(job)
    save(context, jobs)
    return job
  }

  @Synchronized fun recover(context: Context) {
    val jobs = list(context)
    val interrupted = jobs.filter { it.optString("status") in runningStages }
    if (interrupted.isEmpty()) return
    for (job in interrupted) job.put("status", "queued").remove("speed")
    save(context, jobs)
  }

  @Synchronized fun dismiss(context: Context, id: String) {
    val jobs = list(context)
    val filtered = jobs.filterNot { it.optString("id") == id && it.optString("status") !in runningStages }
    if (filtered.size != jobs.size) save(context, filtered)
  }

  @Synchronized fun removeTerminal(context: Context) {
    val jobs = list(context).filterNot { job ->
      val status = job.optString("status")
      status in setOf("cancelled", "failed") || (status == "completed" && job.optBoolean("imported"))
    }
    save(context, jobs)
  }
}

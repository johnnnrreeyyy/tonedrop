package com.tonedrop.downloads

import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.graphics.Bitmap
import android.graphics.BitmapFactory
import android.net.ConnectivityManager
import android.net.Network
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.util.LruCache
import org.json.JSONObject
import java.io.ByteArrayOutputStream
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.util.UUID
import java.util.concurrent.Executors

class DownloadService : Service() {
  companion object {
    private val cancellations = Executors.newSingleThreadExecutor()
    @Volatile var isRunning = false
      private set

    fun start(context: Context, id: String? = null, action: String? = null) {
      val intent = Intent(context, DownloadService::class.java).setAction(action).putExtra("id", id)
      try {
        context.startForegroundService(intent)
      } catch (_: RuntimeException) {
        // If Android blocks background FGS start (e.g. battery restriction), state remains persisted in DownloadStore for next wake.
      }
    }

    fun discardJobFiles(context: Context, job: JSONObject) {
      downloadPart(context, job.getString("id")).delete()
      job.optString("localPath").takeIf(String::isNotBlank)?.let { path ->
        val file = File(path)
        if (file.parentFile == downloadDirectory(context)) file.delete()
      }
    }
  }

  private val main = Handler(Looper.getMainLooper())
  private val executor = Executors.newFixedThreadPool(3)
  private val thumbnails = Executors.newFixedThreadPool(2)
  private val running = mutableMapOf<String, DownloadWorker>()
  private val requestedThumbnails = mutableSetOf<String>()
  private val bitmapCache = LruCache<String, Bitmap>(24)
  private lateinit var logo: Bitmap
  private var shuttingDown = false
  private var watchingNetwork = false
  private val networkCallback = object : ConnectivityManager.NetworkCallback() {
    override fun onAvailable(network: Network) {
      main.post {
        if (!shuttingDown) {
          for (worker in running.values) worker.connectionAvailable()
          for (job in DownloadStore.list(this@DownloadService).filter { it.optBoolean("cancelPending") }) cancelOnServer(job)
        }
      }
    }
  }

  override fun onCreate() {
    super.onCreate()
    isRunning = true
    DownloadNotifications.register(this)
    DownloadStore.recover(this)
    logo = DownloadNotifications.createBrandTile(this)
    watchingNetwork = runCatching {
      getSystemService(ConnectivityManager::class.java)?.registerDefaultNetworkCallback(networkCallback)
    }.isSuccess
  }

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val jobs = DownloadStore.list(this)
    try {
      startForeground(
        DownloadNotifications.SUMMARY,
        DownloadNotifications.summary(this, jobs),
        ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
      )
    } catch (_: RuntimeException) {
      stopSelf()
      return START_NOT_STICKY
    }
    val id = intent?.getStringExtra("id")
    if (id != null) command(id, intent.action.orEmpty())
    for (job in DownloadStore.list(this)) {
      if (job.optBoolean("cancelPending")) cancelOnServer(job)
      if (job.optString("status") == "queued") publish(job)
    }
    schedule()
    return START_STICKY
  }

  private fun command(id: String, action: String) {
    val job = DownloadStore.get(this, id) ?: return
    val status = job.optString("status")
    val canStop = status in setOf("queued", "initializing", "retrieving", "serverQueued", "converting", "downloading", "waiting", "verifying", "saving")
    if (action == "dismiss") {
      if (status !in DownloadStore.runningStages) {
        DownloadNotifications.cancel(this, job.optInt("notificationId"))
        DownloadStore.dismiss(this, id)
      }
      return
    }
    val updated = when (action) {
      "pause" -> if (canStop && status !in setOf("verifying", "saving")) {
        running[id]?.stop()
        DownloadStore.update(this, id) {
          it.put("status", "paused").put("bytes", downloadPart(this, id).length().coerceAtLeast(it.optLong("bytes"))).remove("speed")
        }
      } else null
      "resume" -> if (status == "paused") DownloadStore.update(this, id) { it.put("status", "queued") } else null
      "retry" -> if (status == "failed" || status == "cancelled") {
        DownloadStore.update(this, id) {
          if (status == "cancelled" || (it.optString("localPath").isBlank() && it.optBoolean("restartServer"))) {
            it.put("serverId", UUID.randomUUID().toString()).remove("etag")
            downloadPart(this, id).delete()
            it.put("bytes", 0L).remove("totalBytes")
            it.remove("localPath")
            it.remove("localUri")
            it.remove("galleryUri")
          }
          it.put("status", "queued").remove("error")
          it.remove("restartServer")
          it.remove("cancelPending")
        }
      } else null
      "cancel" -> if (canStop || status == "paused" || status == "failed") {
        running[id]?.stop()
        val cancelled = DownloadStore.update(this, id) {
          it.put("status", "cancelled").put("cancelPending", true).remove("speed")
        }
        if (!running.containsKey(id) && cancelled != null) discardJobFiles(this, cancelled)
        cancelled
      } else null
      else -> null
    }
    if (updated != null) {
      publish(updated)
      updateSummary()
    }
  }

  private val cancelling = mutableSetOf<String>()

  private fun cancelOnServer(job: JSONObject) {
    val id = job.getString("id")
    val serverId = job.getString("serverId")
    if (!cancelling.add(serverId)) return
    val app = applicationContext
    cancellations.submit {
      try {
        val url = URL("${job.getString("apiBase").trimEnd('/')}/api/cancel/$serverId")
        val request = url.openConnection() as HttpURLConnection
        try {
          request.requestMethod = "POST"
          request.setRequestProperty("Bypass-Tunnel-Reminder", "true")
          request.connectTimeout = 5000
          request.readTimeout = 5000
          if (request.responseCode in 200..299) DownloadStore.update(app, id) {
            if (it.optString("serverId") == serverId) it.remove("cancelPending")
          }
        } finally { request.disconnect() }
      } catch (_: Exception) {
        // Retried when the network recovers or DownloadManager wakes the service.
      } finally { main.post { cancelling.remove(serverId) } }
    }
  }

  private fun publish(job: JSONObject) {
    val id = job.getString("id")
    DownloadNotifications.show(this, job, bitmapCache.get(id) ?: logo)
    val url = job.optString("thumbnail").takeIf { it.startsWith("https://", ignoreCase = true) } ?: return
    if (!requestedThumbnails.add(id) || shuttingDown) return
    thumbnails.submit {
      val bitmap = fetchThumbnail(url)
      if (bitmap != null) main.post {
        if (!shuttingDown) {
          bitmapCache.put(id, bitmap)
          DownloadStore.get(this, id)?.let { DownloadNotifications.show(this, it, bitmap) }
        }
      }
    }
  }

  private fun fetchThumbnail(url: String): Bitmap? = runCatching {
    val host = runCatching { URL(url).host.lowercase() }.getOrDefault("")
    val http = URL(url).openConnection() as HttpURLConnection
    try {
      http.connectTimeout = 4500
      http.readTimeout = 4500
      http.instanceFollowRedirects = true
      http.setRequestProperty("User-Agent", "Mozilla/5.0")
      if (host.contains("tiktok") || host.contains("byte") || host.contains("tikwm")) {
        http.setRequestProperty("Referer", "https://www.tiktok.com/")
      }
      if (http.responseCode != 200 || !http.contentType.orEmpty().startsWith("image/")) return null
      val bytes = http.inputStream.use { input ->
        val out = ByteArrayOutputStream()
        val buffer = ByteArray(8192)
        while (true) {
          val n = input.read(buffer)
          if (n < 0) break
          if (out.size() + n > 512 * 1024) return null
          out.write(buffer, 0, n)
        }
        out.toByteArray()
      }
      val bounds = BitmapFactory.Options().apply { inJustDecodeBounds = true }
      BitmapFactory.decodeByteArray(bytes, 0, bytes.size, bounds)
      if (bounds.outWidth < 1 || bounds.outHeight < 1) return null
      val options = BitmapFactory.Options().apply {
        inSampleSize = 1
        while (maxOf(bounds.outWidth, bounds.outHeight) / inSampleSize > 200) inSampleSize *= 2
      }
      val decoded = BitmapFactory.decodeByteArray(bytes, 0, bytes.size, options) ?: return null
      val rounded = DownloadNotifications.roundBitmap(decoded)
      if (rounded !== decoded) decoded.recycle()
      rounded
    } finally { http.disconnect() }
  }.getOrNull()

  private fun updateSummary() {
    if (shuttingDown) return
    val jobs = DownloadStore.list(this)
    val waiting = jobs.count { it.optString("status") == "queued" && !running.containsKey(it.getString("id")) }
    if (running.isEmpty() && waiting == 0) {
      stopForeground(STOP_FOREGROUND_REMOVE)
      stopSelf()
    } else {
      runCatching {
        getSystemService(NotificationManager::class.java)?.notify(
          DownloadNotifications.SUMMARY,
          DownloadNotifications.summary(this, jobs)
        )
      }
    }
  }

  private fun schedule() {
    if (shuttingDown) return
    val queued = DownloadStore.list(this).filter { it.optString("status") == "queued" }
    for (job in queued.filterNot { running.containsKey(it.getString("id")) }
      .take((DownloadStore.limit(this) - running.size).coerceAtLeast(0))) {
      val id = job.getString("id")
      val worker = DownloadWorker(applicationContext, id) { updated ->
        main.post {
          if (!shuttingDown && DownloadStore.get(this, id)?.optString("status") == updated.optString("status")) {
            publish(updated)
            updateSummary()
          }
        }
      }
      running[id] = worker
      executor.submit {
        try {
          worker.run()
        } finally {
          main.post {
            running.remove(id)
            val latest = DownloadStore.get(this, id)
            if (latest?.optString("status") == "cancelled") discardJobFiles(this, latest)
            if (!shuttingDown && latest != null) publish(latest)
            schedule()
          }
        }
      }
    }
    val waiting = queued.count { !running.containsKey(it.getString("id")) }
    if (running.isEmpty() && waiting == 0) {
      stopForeground(STOP_FOREGROUND_REMOVE)
      stopSelf()
    } else {
      startForeground(
        DownloadNotifications.SUMMARY,
        DownloadNotifications.summary(this, DownloadStore.list(this)),
        ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC
      )
    }
  }

  override fun onTimeout(startId: Int, fgsType: Int) {
    for (worker in running.values) worker.stop()
    DownloadStore.recover(this)
    for (job in DownloadStore.list(this).filter { it.optString("status") == "queued" }) publish(job)
    shuttingDown = true
    stopForeground(STOP_FOREGROUND_REMOVE)
    stopSelf()
  }

  override fun onDestroy() {
    isRunning = false
    shuttingDown = true
    if (watchingNetwork) runCatching {
      getSystemService(ConnectivityManager::class.java)?.unregisterNetworkCallback(networkCallback)
    }
    for (worker in running.values) worker.stop()
    executor.shutdownNow()
    thumbnails.shutdownNow()
    super.onDestroy()
  }
}

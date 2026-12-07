package com.tonedrop.downloads

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import java.net.HttpURLConnection
import java.net.URL

class DownloadActionReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val action = intent.action.orEmpty()
    val id = intent.getStringExtra("id") ?: return
    val app = context.applicationContext

    when (action) {
      "dismiss" -> {
        val job = DownloadStore.get(app, id)
        if (job != null) {
          DownloadNotifications.cancel(app, job.optInt("notificationId"))
          DownloadStore.dismiss(app, id)
        }
      }
      "resume", "retry" -> {
        DownloadService.start(app, id, action)
      }
      "pause", "cancel" -> {
        if (DownloadService.isRunning) {
          DownloadService.start(app, id, action)
        } else {
          handleIdleStopAction(app, id, action)
        }
      }
    }
  }

  private fun handleIdleStopAction(app: Context, id: String, action: String) {
    val job = DownloadStore.get(app, id) ?: return
    val status = job.optString("status")
    val canStop = status in setOf("queued", "initializing", "retrieving", "serverQueued", "converting", "downloading", "waiting")
    if (action == "pause" && canStop) {
      val updated = DownloadStore.update(app, id) {
        it.put("status", "paused")
        val part = downloadPart(app, id)
        if (part.isFile) it.put("bytes", part.length())
        it.remove("speed")
      }
      if (updated != null) DownloadNotifications.show(app, updated)
      return
    }
    if (action == "cancel" && (canStop || status == "paused" || status == "failed")) {
      val updated = DownloadStore.update(app, id) {
        it.put("status", "cancelled").put("cancelPending", true).remove("speed")
      } ?: return
      DownloadService.discardJobFiles(app, updated)
      DownloadNotifications.show(app, updated)
      val serverId = updated.optString("serverId")
      val apiBase = updated.optString("apiBase").trimEnd('/')
      if (serverId.isNotBlank() && apiBase.isNotBlank()) {
        val pending = goAsync()
        Thread {
          try {
            val http = URL("$apiBase/api/cancel/$serverId").openConnection() as HttpURLConnection
            try {
              http.requestMethod = "POST"
              http.setRequestProperty("Bypass-Tunnel-Reminder", "true")
              http.connectTimeout = 5000
              http.readTimeout = 5000
              if (http.responseCode in 200..299) {
                DownloadStore.update(app, id) {
                  if (it.optString("serverId") == serverId) it.remove("cancelPending")
                }
              }
            } finally {
              http.disconnect()
            }
          } catch (_: Exception) {
          } finally {
            pending.finish()
          }
        }.start()
      }
    }
  }
}

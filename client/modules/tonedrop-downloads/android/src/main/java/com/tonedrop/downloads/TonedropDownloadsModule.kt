package com.tonedrop.downloads

import android.content.Context
import android.os.Build
import android.os.Handler
import android.os.Looper
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import org.json.JSONArray

class TonedropDownloadsModule : Module() {
  private val context: Context
    get() = requireNotNull(appContext.reactContext).applicationContext

  override fun definition() = ModuleDefinition {
    Name("TonedropDownloads")
    Events("onDownloadChange")

    OnStartObserving {
      DownloadStore.onChange = {
        Handler(Looper.getMainLooper()).post { sendEvent("onDownloadChange", android.os.Bundle()) }
      }
    }
    OnStopObserving { DownloadStore.onChange = null }

    AsyncFunction("list") { JSONArray(DownloadStore.list(context)).toString() }
    AsyncFunction("enqueue") { payload: String ->
      check(Build.VERSION.SDK_INT >= 29)
      val added = DownloadStore.enqueue(context, payload)
      if (added > 0) DownloadService.start(context)
      added
    }
    AsyncFunction("wake") {
      if (DownloadStore.list(context).any {
        it.optBoolean("cancelPending") || it.optString("status") == "queued" || it.optString("status") in DownloadStore.runningStages
      }) {
        DownloadService.start(context)
      }
    }
    AsyncFunction("command") { id: String, action: String ->
      if (action == "dismiss") {
        val job = DownloadStore.get(context, id)
        if (job != null && job.optString("status") !in DownloadStore.runningStages) {
          DownloadNotifications.cancel(context, job.optInt("notificationId"))
          DownloadStore.dismiss(context, id)
        }
      } else {
        DownloadService.start(context, id, action)
      }
    }
    AsyncFunction("getConcurrency") { DownloadStore.limit(context) }
    AsyncFunction("setConcurrency") { count: Int ->
      DownloadStore.setLimit(context, count)
      if (DownloadStore.list(context).any { it.optString("status") == "queued" }) DownloadService.start(context)
    }
    AsyncFunction("markImported") { id: String -> DownloadStore.update(context, id) { it.put("imported", true) }; Unit }
    AsyncFunction("clearFinished") {
      DownloadNotifications.clearFinished(context, DownloadStore.list(context))
      DownloadStore.removeTerminal(context)
    }
  }
}

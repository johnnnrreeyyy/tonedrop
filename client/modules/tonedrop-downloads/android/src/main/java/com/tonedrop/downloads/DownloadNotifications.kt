package com.tonedrop.downloads

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.graphics.Bitmap
import android.graphics.BitmapShader
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Matrix
import android.graphics.Paint
import android.graphics.RectF
import android.graphics.Shader
import android.net.Uri
import android.text.SpannableStringBuilder
import android.text.Spanned
import android.text.format.Formatter
import android.text.style.ForegroundColorSpan
import org.json.JSONObject

internal object DownloadNotifications {
  const val SUMMARY = 37
  private const val CHANNEL = "tonedrop-transfers"
  private const val RESULTS = "tonedrop-transfer-results"
  private const val GROUP = "tonedrop.downloads"

  private val GOLD = Color.rgb(238, 162, 26)
  private val GOLD_TEXT = Color.rgb(217, 138, 0)
  private val GREEN_TEXT = Color.rgb(22, 163, 74)
  private val RED_TEXT = Color.rgb(220, 38, 38)
  private val MUTED_TEXT = Color.rgb(113, 113, 122)

  private fun manager(context: Context) =
    requireNotNull(context.getSystemService(NotificationManager::class.java))

  fun register(context: Context) {
    val nm = manager(context)
    nm.createNotificationChannel(
      NotificationChannel(CHANNEL, "Active downloads", NotificationManager.IMPORTANCE_LOW).apply {
        description = "Shows live download progress and controls."
        setShowBadge(false)
      }
    )
    nm.createNotificationChannel(
      NotificationChannel(RESULTS, "Download updates", NotificationManager.IMPORTANCE_DEFAULT).apply {
        description = "Notifies when downloads finish or need attention."
        setShowBadge(true)
      }
    )
  }

  private fun open(context: Context, route: String): PendingIntent {
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse("tonedrop://downloads$route"))
      .setPackage(context.packageName)
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP or Intent.FLAG_ACTIVITY_SINGLE_TOP)
    return PendingIntent.getActivity(
      context,
      "open:$route".hashCode(),
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
  }

  private fun control(context: Context, id: String, action: String): PendingIntent {
    val intent = Intent(context, DownloadActionReceiver::class.java)
      .setAction(action)
      .setData(Uri.parse("tonedrop-transfer://$id/$action"))
      .putExtra("id", id)
    return PendingIntent.getBroadcast(
      context,
      "$id:$action".hashCode(),
      intent,
      PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
    )
  }

  private fun builder(context: Context, channel: String) = Notification.Builder(context, channel)
    .setSmallIcon(R.drawable.tonedrop_download_mark)
    .setColor(GOLD)
    .setCategory(Notification.CATEGORY_PROGRESS)
    .setVisibility(Notification.VISIBILITY_PRIVATE)
    .setOnlyAlertOnce(true)

  fun roundBitmap(source: Bitmap, sizePx: Int = 144, radiusPx: Float = 24f): Bitmap {
    val output = Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(output)
    val paint = Paint(Paint.ANTI_ALIAS_FLAG)
    val scale = maxOf(sizePx.toFloat() / source.width, sizePx.toFloat() / source.height)
    val dx = (sizePx - source.width * scale) / 2f
    val dy = (sizePx - source.height * scale) / 2f
    val matrix = Matrix().apply {
      setScale(scale, scale)
      postTranslate(dx, dy)
    }
    paint.shader = BitmapShader(source, Shader.TileMode.CLAMP, Shader.TileMode.CLAMP).apply {
      setLocalMatrix(matrix)
    }
    canvas.drawRoundRect(RectF(0f, 0f, sizePx.toFloat(), sizePx.toFloat()), radiusPx, radiusPx, paint)
    return output
  }

  fun createBrandTile(context: Context, sizePx: Int = 144): Bitmap {
    val bitmap = Bitmap.createBitmap(sizePx, sizePx, Bitmap.Config.ARGB_8888)
    val canvas = Canvas(bitmap)
    val bgPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply { color = Color.rgb(23, 23, 27) }
    val borderPaint = Paint(Paint.ANTI_ALIAS_FLAG).apply {
      color = Color.argb(110, 238, 162, 26)
      style = Paint.Style.STROKE
      strokeWidth = 3f
    }
    val rect = RectF(2f, 2f, sizePx - 2f, sizePx - 2f)
    canvas.drawRoundRect(rect, 26f, 26f, bgPaint)
    canvas.drawRoundRect(rect, 26f, 26f, borderPaint)
    val mark = context.getDrawable(R.drawable.tonedrop_download_mark)
    if (mark != null) {
      val inset = (sizePx * 0.24f).toInt()
      mark.setTint(GOLD)
      mark.setBounds(inset, inset, sizePx - inset, sizePx - inset)
      mark.draw(canvas)
    }
    return bitmap
  }

  private fun colored(text: String, color: Int): CharSequence =
    SpannableStringBuilder(text).apply {
      setSpan(ForegroundColorSpan(color), 0, text.length, Spanned.SPAN_EXCLUSIVE_EXCLUSIVE)
    }

  private fun formatEta(seconds: Long): String =
    if (seconds < 60) "${seconds}s left" else "${(seconds + 59) / 60} min left"

  fun label(status: String, format: String = ""): String = when (status) {
    "queued" -> "Waiting in queue"
    "serverQueued" -> "Waiting in server queue"
    "initializing" -> "Initializing download"
    "retrieving" -> "Retrieving media information"
    "converting" -> "Converting media"
    "downloading" -> when (format.lowercase()) {
      "mp3" -> "Downloading audio"
      "mp4" -> "Downloading video"
      "jpg", "jpeg", "png", "webp", "gif", "image" -> "Downloading image"
      else -> "Downloading media"
    }
    "paused" -> "Download paused"
    "waiting" -> "Waiting for internet connection"
    "verifying" -> "Verifying downloaded file"
    "saving" -> "Saving to gallery"
    "completed" -> "Download completed"
    "failed" -> "Download failed"
    "cancelled" -> "Download cancelled"
    else -> "Download"
  }

  fun summary(context: Context, jobs: List<JSONObject>): Notification {
    val active = jobs.filter { it.optString("status") in DownloadStore.runningStages }
    val queued = jobs.filter { it.optString("status") == "queued" }
    val totalSpeed = active.filter { it.optString("status") == "downloading" }.sumOf { it.optLong("speed").coerceAtLeast(0L) }
    val headline = when {
      active.isEmpty() && queued.isEmpty() -> "Tonedrop Downloads"
      active.size == 1 && queued.isEmpty() -> "Downloading 1 file"
      else -> "Downloading ${active.size} · ${queued.size} queued"
    }
    val subParts = listOfNotNull(
      active.size.takeIf { it > 0 }?.let { "$it active" },
      queued.size.takeIf { it > 0 }?.let { "$it queued" },
      totalSpeed.takeIf { it > 0 }?.let { "${Formatter.formatShortFileSize(context, it)}/s" }
    ).joinToString(" · ").ifBlank { "Opening download manager" }

    val style = Notification.InboxStyle().setSummaryText(subParts)
    for (job in (active + queued).take(5)) {
      val title = job.optString("title", "Media").take(42)
      val status = job.optString("status")
      val bytes = job.optLong("bytes").coerceAtLeast(0L)
      val total = job.optLong("totalBytes")
      val pct = if (total > 0) "${((bytes.toDouble() / total) * 100).toInt().coerceIn(0, 100)}%" else label(status, job.optString("ext", job.optString("format")))
      style.addLine("$title — $pct")
    }

    return builder(context, CHANNEL)
      .setContentTitle(headline)
      .setContentText(subParts)
      .setStyle(style)
      .setContentIntent(open(context, ""))
      .setGroup(GROUP)
      .setGroupSummary(true)
      .setGroupAlertBehavior(Notification.GROUP_ALERT_CHILDREN)
      .setOngoing(true)
      .build()
  }

  fun show(context: Context, job: JSONObject, thumbnail: Bitmap? = null) {
    val id = job.getString("id")
    val status = job.getString("status")
    val terminal = status in DownloadStore.terminalStages
    val paused = status == "paused"
    val active = !terminal && !paused

    val bytes = job.optLong("bytes").coerceAtLeast(0L)
    val total = job.optLong("totalBytes")
    val speed = job.optLong("speed")
    val percent = if (total > 0) ((bytes.toDouble() / total) * 100).toInt().coerceIn(0, 100) else null
    val format = job.optString("ext", job.optString("format")).uppercase()
    val metadata = listOf(job.optString("platform"), format, job.optString("quality").uppercase())
      .filter(String::isNotBlank)
      .joinToString(" · ")

    val byteText = when {
      total > 0 -> "${Formatter.formatShortFileSize(context, bytes)} / ${Formatter.formatShortFileSize(context, total)}"
      bytes > 0 -> Formatter.formatShortFileSize(context, bytes)
      else -> null
    }
    val completedSize = if (total > 0) Formatter.formatShortFileSize(context, total) else byteText
    val speedText = speed.takeIf { status == "downloading" && it > 0 }?.let { "${Formatter.formatShortFileSize(context, it)}/s" }
    val etaText = if (status == "downloading" && total > bytes && speed > 0) {
      formatEta((total - bytes + speed - 1) / speed)
    } else null

    val headline = label(status, format)
    val statusLine = when (status) {
      "downloading" -> {
        val parts = listOfNotNull(percent?.let { "$it%" }, speedText, etaText).joinToString(" · ")
        colored(parts.ifBlank { headline }, GOLD_TEXT)
      }
      "paused" -> {
        val prefix = percent?.let { "$it% completed · " } ?: ""
        colored("${prefix}Tap Resume to continue", GOLD_TEXT)
      }
      "waiting" -> {
        val prefix = percent?.let { "$it% · " } ?: ""
        colored("${prefix}Waiting for internet connection…", GOLD_TEXT)
      }
      "completed" -> {
        val dest = when (format.lowercase()) {
          "mp3" -> "Audio saved to Music library"
          "mp4" -> "Video saved to your gallery"
          else -> "Image saved to your gallery"
        }
        colored(dest, GREEN_TEXT)
      }
      "failed" -> {
        val reason = job.optString("error").takeIf(String::isNotBlank) ?: "Connection interrupted"
        colored("$reason · Tap Retry", RED_TEXT)
      }
      "cancelled" -> colored("Download cancelled", MUTED_TEXT)
      else -> colored(headline, GOLD_TEXT)
    }

    val metaLine = when (status) {
      "completed" -> listOfNotNull(metadata.takeIf(String::isNotBlank), completedSize).joinToString(" · ")
      else -> listOfNotNull(metadata.takeIf(String::isNotBlank), byteText).joinToString(" · ")
    }

    val expanded = SpannableStringBuilder().apply {
      if (metaLine.isNotBlank()) {
        append(metaLine)
        append("\n")
      }
      append(statusLine)
    }

    val collapsedText = if (status == "downloading") {
      listOfNotNull(percent?.let { "$it%" }, byteText, speedText).joinToString(" · ").ifBlank { headline }
    } else {
      statusLine
    }

    val tapRoute = if (status == "completed") "/$id" else ""
    val notification = builder(context, if (terminal) RESULTS else CHANNEL)
      .setContentTitle(job.optString("title", headline).take(160))
      .setSubText(metadata.take(100))
      .setContentText(collapsedText)
      .setStyle(Notification.BigTextStyle().bigText(expanded))
      .setContentIntent(open(context, tapRoute))
      .setOngoing(active)
      .setAutoCancel(terminal)
      .setLargeIcon(thumbnail ?: createBrandTile(context))

    if (active) {
      notification.setGroup(GROUP).setGroupAlertBehavior(Notification.GROUP_ALERT_CHILDREN)
    }

    when (status) {
      "downloading" -> notification.setProgress(100, percent ?: 0, percent == null)
      "paused" -> notification.setProgress(100, percent ?: 0, false)
      "waiting" -> notification.setProgress(100, percent ?: 0, percent == null)
      "queued", "serverQueued", "initializing", "retrieving", "converting", "verifying", "saving" ->
        notification.setProgress(0, 0, true)
    }

    fun addAction(action: String, title: String) {
      notification.addAction(Notification.Action.Builder(0, title, control(context, id, action)).build())
    }

    when (status) {
      "queued", "serverQueued", "initializing", "retrieving", "converting", "downloading", "waiting" -> {
        addAction("pause", "Pause")
        addAction("cancel", "Cancel")
      }
      "verifying", "saving" -> {
        addAction("cancel", "Cancel")
      }
      "paused" -> {
        addAction("resume", "Resume")
        addAction("cancel", "Cancel")
      }
      "failed" -> {
        addAction("retry", "Retry")
        addAction("dismiss", "Dismiss")
      }
      "cancelled" -> {
        addAction("retry", "Retry")
        addAction("dismiss", "Dismiss")
      }
      "completed" -> {
        notification.addAction(Notification.Action.Builder(0, "Open File", open(context, "/$id")).build())
        notification.addAction(Notification.Action.Builder(0, "View Downloads", open(context, "")).build())
      }
    }

    try {
      manager(context).notify(job.getInt("notificationId"), notification.build())
    } catch (_: SecurityException) {
    }
  }

  fun cancel(context: Context, notificationId: Int) {
    if (notificationId > 0) {
      runCatching { manager(context).cancel(notificationId) }
    }
  }

  fun clearFinished(context: Context, jobs: List<JSONObject>) {
    for (job in jobs) {
      val status = job.optString("status")
      if (status in setOf("cancelled", "failed") || (status == "completed" && job.optBoolean("imported"))) {
        cancel(context, job.getInt("notificationId"))
      }
    }
  }
}

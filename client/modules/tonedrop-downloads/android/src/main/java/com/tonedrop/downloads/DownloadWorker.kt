package com.tonedrop.downloads

import android.content.ContentValues
import android.content.Context
import android.graphics.ImageDecoder
import android.media.MediaMetadataRetriever
import android.net.ConnectivityManager
import android.net.Uri
import android.os.Environment
import android.os.PowerManager
import android.os.SystemClock
import android.provider.MediaStore
import android.provider.DocumentsContract
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.RandomAccessFile
import java.net.HttpURLConnection
import java.net.URL
import java.util.concurrent.atomic.AtomicBoolean
import java.util.concurrent.Semaphore
import java.util.concurrent.TimeUnit

internal fun downloadDirectory(context: Context) = File(context.filesDir, "background-downloads").apply { mkdirs() }
internal fun downloadPart(context: Context, id: String) = File(downloadDirectory(context), "$id.part")
private val imageTypes = mapOf("jpg" to "image/jpeg", "png" to "image/png", "webp" to "image/webp", "gif" to "image/gif")
private val validTypes = imageTypes + mapOf("mp3" to "audio/mpeg", "mp4" to "video/mp4")
private val rangePattern = Regex("bytes (\\d+)-(\\d+)/(\\d+)")
private val tiktokCdn = Regex("(?:^|\\.)(?:tiktokcdn(?:-us|-eu|-sg|-in)?\\.com|tiktokcdn\\.net|tiktokv\\.com|byteoversea\\.com|ibytedtos\\.com|byteimg\\.com|tikwm\\.com)$", RegexOption.IGNORE_CASE)
private val instagramCdn = Regex("(?:^|\\.)(?:cdninstagram\\.com|fbcdn\\.net)$", RegexOption.IGNORE_CASE)
private const val MAX_PHOTO_BYTES = 32L * 1024 * 1024

private class RetryConnection(message: String) : IOException(message)
private class TransferFailure(message: String) : Exception(message)

internal class DownloadWorker(
  private val context: Context,
  private val id: String,
  private val changed: (JSONObject) -> Unit,
) {
  private val stopping = AtomicBoolean(false)
  private val retrySignal = Semaphore(0)
  @Volatile private var connection: HttpURLConnection? = null
  @Volatile private var thread: Thread? = null

  fun stop() {
    stopping.set(true)
    connection?.disconnect()
    thread?.interrupt()
  }

  fun connectionAvailable() {
    if (retrySignal.availablePermits() == 0) retrySignal.release()
  }

  private fun checkActive() {
    if (stopping.get() || Thread.currentThread().isInterrupted) throw InterruptedException()
  }

  private fun current() = DownloadStore.get(context, id) ?: throw InterruptedException()

  private fun update(change: (JSONObject) -> Unit) {
    checkActive()
    val job = DownloadStore.update(context, id) {
      checkActive()
      change(it)
    } ?: throw InterruptedException()
    changed(job)
  }

  private fun status(stage: String) {
    if (current().optString("status") != stage) update {
      it.put("status", stage).remove("speed")
      if (stage == "completed") it.put("finishedAt", System.currentTimeMillis())
    }
  }

  fun run() {
    thread = Thread.currentThread()
    try {
      var delay = 2000L
      while (true) {
        checkActive()
        val power = requireNotNull(context.getSystemService(PowerManager::class.java))
        val wakeLock = power.newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "Tonedrop:Download")
        try {
          wakeLock.acquire(6L * 60 * 60 * 1000)
          val job = current()
          val local = job.optString("localPath").takeIf(String::isNotBlank)?.let(::File)
          if (local != null && local.isFile && local.length() == job.optLong("bytes")) {
            save(local, job.getString("ext"))
          } else {
            val prepared = getTransfer(job)
            val (part, ext) = transfer(prepared)
            status("verifying")
            verify(part, ext)
            val name = current().optString("title", "Tonedrop_download")
              .replace(Regex("[^A-Za-z0-9_-]+"), "_").trim('_').take(72).ifBlank { "tonedrop" }
            val localFile = File(downloadDirectory(context), "$name-${id.take(8)}.$ext")
            val size = part.length()
            if (!part.renameTo(localFile)) throw TransferFailure("Could not keep the downloaded file. Check device storage.")
            update { it.put("localPath", localFile.absolutePath).put("localUri", Uri.fromFile(localFile).toString())
              .put("ext", ext).put("bytes", size).put("totalBytes", size) }
            save(localFile, ext)
          }
          return
        } catch (err: IOException) {
          checkActive()
          status("waiting")
        } finally {
          if (wakeLock.isHeld) wakeLock.release()
        }
        val reconnected = retrySignal.tryAcquire(delay, TimeUnit.MILLISECONDS)
        delay = if (reconnected) 2000L else (delay * 2).coerceAtMost(60000L)
      }
    } catch (_: InterruptedException) {
      // Pause, cancellation and service shutdown preserve state in the service.
    } catch (err: Exception) {
      if (!stopping.get()) {
        val message = if (err is TransferFailure) err.message else "Could not finish this download. Tap Retry to try again."
        update { it.put("status", "failed").put("error", message).remove("speed") }
      }
    } finally {
      connection?.disconnect()
      thread = null
    }
  }

  private data class Transfer(val url: String, val ext: String, val size: Long, val direct: Boolean = false, val referer: String? = null)

  private fun directMedia(job: JSONObject): Transfer? {
    val platform = job.optString("platform")
    if (platform == "TikTok") {
      val url = runCatching { URL(job.optString("directImageUrl")) }.getOrNull() ?: return null
      if (url.protocol != "https" || !tiktokCdn.containsMatchIn(url.host)) return null
      return Transfer(url.toString(), "jpg", 0L, true, "https://www.tiktok.com/")
    }
    if (platform == "Instagram") {
      val format = job.optString("format").lowercase()
      if (format == "mp4") {
        val url = runCatching { URL(job.optString("directMediaUrl")) }.getOrNull() ?: return null
        if (url.protocol != "https" || !instagramCdn.containsMatchIn(url.host)) return null
        return Transfer(url.toString(), "mp4", 0L, true, "https://www.instagram.com/")
      }
      if (format in imageTypes) {
        val raw = job.optString("directImageUrl").ifBlank { job.optString("selectedImageUrl") }
        val url = runCatching { URL(raw) }.getOrNull() ?: return null
        if (url.protocol != "https" || !instagramCdn.containsMatchIn(url.host)) return null
        return Transfer(url.toString(), "jpg", 0L, true, "https://www.instagram.com/")
      }
    }
    return null
  }

  private fun getTransfer(initial: JSONObject): Transfer {
    val base = initial.getString("apiBase").trimEnd('/')
    val serverId = initial.getString("serverId")
    status("initializing")
    val payload = JSONObject().put("clientJobId", serverId)
    for (field in listOf("url", "format", "quality", "selectedImageUrl", "directMediaUrl", "imageIndex")) {
      if (initial.has(field) && !initial.isNull(field)) payload.put(field, initial.get(field))
    }
    initial.optString("title").takeIf(String::isNotBlank)?.let { payload.put("mediaTitle", it) }
    var snapshot = fetchJson("$base/api/convert", payload)
    while (true) {
      when (snapshot.optString("status")) {
        "completed" -> {
          val title = snapshot.optString("title")
          val ext = snapshot.optString("ext").lowercase()
          if (ext !in validTypes) throw TransferFailure("The server returned an unsupported file format.")
          update { if (title.isNotBlank()) it.put("title", title); it.put("ext", ext) }
          return Transfer("$base/api/file/$serverId", ext, snapshot.optLong("fileSize"))
        }
        "failed" -> {
          val subtitle = snapshot.optJSONObject("restriction")?.optString("subtitle").orEmpty()
          val confirmedGated = subtitle == "Gated or Restricted Post" || subtitle == "Private or Deleted Post"
          if (!snapshot.optBoolean("restricted") || !confirmedGated) directMedia(initial)?.let { return it }
          update { it.put("restartServer", true) }
          throw TransferFailure(snapshot.optString("error", "The server could not prepare this file.").take(220))
        }
        "cancelled" -> {
          update { it.put("restartServer", true) }
          throw TransferFailure("The server cancelled this transfer. Tap Retry to start it again.")
        }
      }
      val snapshotTitle = snapshot.optString("title").takeIf { it.isNotBlank() && !it.startsWith("Processing media", ignoreCase = true) }
      if (snapshotTitle != null && snapshotTitle != current().optString("title")) {
        update { it.put("title", snapshotTitle) }
      }
      when (snapshot.optString("stage")) {
        "queued" -> status("serverQueued")
        "initializing" -> status("initializing")
        "starting", "downloading_video", "downloading_audio", "downloading" -> status("retrieving")
        "transcoding", "merging" -> status("converting")
        "validating" -> status("verifying")
        else -> status("converting")
      }
      Thread.sleep(1300)
      snapshot = fetchJson("$base/api/progress/$serverId")
    }
  }

  private fun open(url: String, direct: Boolean = false, referer: String? = null): HttpURLConnection {
    checkActive()
    val network = context.getSystemService(ConnectivityManager::class.java)
    if (network != null && network.activeNetwork == null) throw RetryConnection("No network is available")
    return (URL(url).openConnection() as HttpURLConnection).also {
      it.connectTimeout = 15000
      it.readTimeout = if (direct) 18000 else 30000
      it.instanceFollowRedirects = true
      it.setRequestProperty("Accept-Encoding", "identity")
      if (direct) {
        it.setRequestProperty("Referer", referer ?: "https://www.tiktok.com/")
        it.setRequestProperty("Accept", "video/mp4,image/jpeg,image/png,image/webp,image/gif,*/*")
        it.setRequestProperty("User-Agent", "Mozilla/5.0")
      } else {
        it.setRequestProperty("Bypass-Tunnel-Reminder", "true")
      }
      connection = it
    }
  }

  private fun fetchJson(url: String, payload: JSONObject? = null): JSONObject {
    val http = open(url)
    try {
      http.setRequestProperty("Accept", "application/json")
      if (payload != null) {
        http.requestMethod = "POST"
        http.doOutput = true
        http.setRequestProperty("Content-Type", "application/json")
        http.outputStream.use { it.write(payload.toString().toByteArray(Charsets.UTF_8)) }
      }
      val code = http.responseCode
      if (code == 429 || code >= 500) throw RetryConnection("Server unavailable")
      if (code == 404 && payload == null) update { it.put("restartServer", true) }
      if (code !in 200..299) throw TransferFailure("The server rejected this download (HTTP $code).")
      if (!http.contentType.orEmpty().contains("application/json", ignoreCase = true)) throw RetryConnection("Server returned a non-JSON response")
      return http.inputStream.bufferedReader().use { JSONObject(it.readText()) }
    } finally {
      http.disconnect()
      connection = null
    }
  }

  private fun transfer(source: Transfer): Pair<File, String> {
    val job = current()
    val part = downloadPart(context, id)
    val tag = job.optString("etag").takeIf { job.optString("transferUrl") == source.url && !it.startsWith("W/") }
    val offset = if (!tag.isNullOrBlank()) part.length() else 0L
    val http = open(source.url, source.direct, source.referer)
    try {
      if (offset > 0) {
        http.setRequestProperty("Range", "bytes=$offset-")
        http.setRequestProperty("If-Range", tag)
      }
      val code = http.responseCode
      if (code == 429 || code >= 500) throw RetryConnection("Media server unavailable")
      if (code == 404 && !source.direct) update { it.put("restartServer", true) }
      val responseTag = http.getHeaderField("ETag")
      if (code == 416 && offset > 0) {
        val knownSize = http.getHeaderField("Content-Range")?.substringAfterLast('/')?.toLongOrNull()
        if (knownSize == offset && responseTag == tag && (source.size == 0L || source.size == offset)) {
          return part to (if (source.direct) job.getString("ext") else source.ext)
        }
        part.delete()
        throw RetryConnection("Restarting an invalid byte range")
      }
      if (code != 200 && code != 206) throw TransferFailure("The file could not be downloaded (HTTP $code).")
      val allowedCdn = if (source.referer?.contains("instagram") == true) instagramCdn else tiktokCdn
      if (source.direct && !allowedCdn.containsMatchIn(http.url.host)) throw TransferFailure("The media redirected to an unsupported source.")
      val mime = http.contentType.orEmpty().substringBefore(';').trim().lowercase().let { if (it == "image/apng") "image/png" else it }
      val ext = if (source.direct) {
        if (source.ext == "mp4") "mp4" else imageTypes.entries.find { it.value == mime }?.key
      } else {
        source.ext
      }
      val validDirectMp4 = source.direct && ext == "mp4" && (mime == "video/mp4" || mime == "application/octet-stream" || mime.isEmpty())
      if (ext == null || (!validDirectMp4 && mime != validTypes[ext])) throw TransferFailure("The download returned an unexpected file type.")
      val range = if (code == 206) rangePattern.matchEntire(http.getHeaderField("Content-Range").orEmpty()) else null
      val start = if (code == 206) offset else 0L
      if (code == 206 && (range?.groupValues?.get(1)?.toLongOrNull() != start || responseTag != tag)) {
        part.delete()
        throw RetryConnection("Restarting an unmatched file range")
      }
      val total = range?.groupValues?.get(3)?.toLongOrNull()
        ?: http.getHeaderField("Content-Length")?.toLongOrNull()?.takeIf { it > 0 }
        ?: source.size
      if (source.size > 0 && total > 0 && source.size != total) throw TransferFailure("The file size changed before the download finished.")
      if (ext in imageTypes && total > MAX_PHOTO_BYTES) throw TransferFailure("This photo exceeds the 32 MB download limit.")

      val out = try { FileOutputStream(part, start > 0) } catch (_: IOException) {
        throw TransferFailure("Could not write the download. Check device storage.")
      }
      out.use { file ->
        update { it.put("status", "downloading").put("bytes", start).put("totalBytes", total)
          .put("etag", responseTag ?: "").put("transferUrl", source.url).put("ext", ext).remove("speed") }
        http.inputStream.use { input ->
          val buffer = ByteArray(128 * 1024)
          var received = start
          var lastBytes = start
          var lastTime = SystemClock.elapsedRealtime()
          while (true) {
            checkActive()
            val n = input.read(buffer)
            if (n < 0) break
            received += n
            if (ext in imageTypes && received > MAX_PHOTO_BYTES) throw TransferFailure("This photo exceeds the 32 MB download limit.")
            if (total > 0 && received > total) throw TransferFailure("The download exceeded the expected file size.")
            try { file.write(buffer, 0, n) } catch (_: IOException) {
              throw TransferFailure("Could not write the download. Check device storage.")
            }
            val now = SystemClock.elapsedRealtime()
            if (now - lastTime >= 800) {
              val speed = (received - lastBytes) * 1000 / (now - lastTime)
              update { it.put("bytes", received).put("speed", speed) }
              lastTime = now
              lastBytes = received
            }
          }
          if (total > 0 && received < total) throw RetryConnection("Connection ended before the file finished")
          try { file.fd.sync() } catch (_: IOException) {
            throw TransferFailure("Could not finish writing the file. Check device storage.")
          }
          update { it.put("bytes", received).put("totalBytes", received).remove("speed") }
        }
      }
      return part to ext
    } finally {
      http.disconnect()
      connection = null
    }
  }

  private fun verify(file: File, ext: String) {
    val size = file.length()
    val valid = try {
      if (size < 20) false else if (ext in imageTypes) {
        val head = ByteArray(16)
        val tail = ByteArray(16)
        RandomAccessFile(file, "r").use {
          it.readFully(head)
          it.seek(size - tail.size)
          it.readFully(tail)
        }
        val header = head.toString(Charsets.ISO_8859_1)
        val footer = tail.toString(Charsets.ISO_8859_1)
        val container = when (ext) {
          "jpg" -> header.startsWith("\u00ff\u00d8\u00ff") && footer.endsWith("\u00ff\u00d9")
          "png" -> header.startsWith("\u0089PNG\r\n\u001a\n") && footer.endsWith("\u0000\u0000\u0000\u0000IEND\u00aeB\u0060\u0082")
          "gif" -> (header.startsWith("GIF87a") || header.startsWith("GIF89a")) && footer.endsWith(';')
          "webp" -> header.startsWith("RIFF") && header.substring(8, 12) == "WEBP" &&
            (0 until 4).sumOf { (head[it + 4].toLong() and 255L) shl (8 * it) } + 8L == size
          else -> false
        }
        if (!container) false else {
          val bitmap = ImageDecoder.decodeBitmap(ImageDecoder.createSource(file)) { decoder, info, _ ->
            decoder.setOnPartialImageListener { false }
            decoder.setTargetSampleSize(maxOf(1, maxOf(info.size.width, info.size.height) / 1024))
          }
          bitmap.recycle()
          true
        }
      } else {
        val retriever = MediaMetadataRetriever()
        try {
          retriever.setDataSource(file.absolutePath)
          val hasMedia = if (ext == "mp4") MediaMetadataRetriever.METADATA_KEY_HAS_VIDEO else MediaMetadataRetriever.METADATA_KEY_HAS_AUDIO
          retriever.extractMetadata(hasMedia) == "yes"
        } finally { retriever.release() }
      }
    } catch (_: Exception) { false }
    if (!valid) {
      file.delete()
      update { it.put("bytes", 0L).put("restartServer", true).remove("etag") }
      throw TransferFailure("This file is incomplete or could not be verified. Tap Retry to download it again.")
    }
  }

  private fun save(file: File, ext: String) {
    status("saving")
    val resolver = context.contentResolver
    val existing = current().optString("galleryUri").takeIf(String::isNotBlank)?.let(Uri::parse)
    var pending: Uri? = null
    try {
      if (existing != null) {
        val published = resolver.query(existing, arrayOf(MediaStore.MediaColumns.IS_PENDING), null, null, null)?.use {
          it.moveToFirst() && it.getInt(0) == 0
        } ?: false
        if (published) {
          if (ext == "mp3") exportToSelectedFolder(file, ext)
          status("completed")
          return
        }
        resolver.delete(existing, null, null)
      }
      val (collection, folder) = when (ext) {
        "mp3" -> MediaStore.Audio.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY) to Environment.DIRECTORY_MUSIC
        "mp4" -> MediaStore.Video.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY) to Environment.DIRECTORY_MOVIES
        else -> MediaStore.Images.Media.getContentUri(MediaStore.VOLUME_EXTERNAL_PRIMARY) to Environment.DIRECTORY_PICTURES
      }
      val values = ContentValues().apply {
        put(MediaStore.MediaColumns.DISPLAY_NAME, file.name)
        put(MediaStore.MediaColumns.MIME_TYPE, validTypes.getValue(ext))
        put(MediaStore.MediaColumns.RELATIVE_PATH, "$folder/Tonedrop")
        put(MediaStore.MediaColumns.IS_PENDING, 1)
      }
      val destination = resolver.insert(collection, values) ?: throw IOException("Could not create MediaStore entry")
      pending = destination
      update { it.put("galleryUri", destination.toString()) }
      val target = resolver.openOutputStream(destination, "w") ?: throw IOException("Could not open MediaStore file")
      target.use { out ->
        file.inputStream().use { input ->
          val buffer = ByteArray(128 * 1024)
          while (true) {
            checkActive()
            val count = input.read(buffer)
            if (count < 0) break
            out.write(buffer, 0, count)
          }
        }
      }
      checkActive()
      val publish = ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) }
      if (resolver.update(destination, publish, null, null) != 1) throw IOException("Could not publish MediaStore file")
      pending = null
      if (ext == "mp3") exportToSelectedFolder(file, ext)
      status("completed")
    } catch (err: Exception) {
      pending?.let { runCatching { resolver.delete(it, null, null) } }
      if (err is InterruptedException) throw err
      throw TransferFailure("The file is kept on this device. Tap Retry to save it to your library.")
    }
  }

  private fun exportToSelectedFolder(file: File, ext: String) {
    val job = current()
    val tree = job.optString("downloadFolder").takeIf { it.startsWith("content://") }?.let(Uri::parse) ?: return
    if (job.optBoolean("folderExported")) return
    val resolver = context.contentResolver
    var target: Uri? = null
    try {
      job.optString("pendingFolderUri").takeIf(String::isNotBlank)?.let {
        DocumentsContract.deleteDocument(resolver, Uri.parse(it))
      }
      val parent = DocumentsContract.buildDocumentUriUsingTree(tree, DocumentsContract.getTreeDocumentId(tree))
      val dest = DocumentsContract.createDocument(resolver, parent, validTypes.getValue(ext), file.name)
        ?: throw IOException("Folder unavailable")
      target = dest
      update { it.put("pendingFolderUri", dest.toString()) }
      val stream = resolver.openOutputStream(dest, "w") ?: throw IOException("Folder unavailable")
      stream.use { out -> file.inputStream().use { it.copyTo(out) } }
      update { it.put("folderExported", true).remove("pendingFolderUri") }
    } catch (err: Exception) {
      target?.let { runCatching { DocumentsContract.deleteDocument(resolver, it) } }
      if (err is InterruptedException) throw err
      update {
        it.remove("pendingFolderUri")
        it.put("warning", "Saved to your library. Your selected Download folder was unavailable.")
      }
    }
  }
}

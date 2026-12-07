# Tonedrop 🎵🎬

Paste a YouTube or TikTok link and save the video, audio, or selected TikTok photos to your phone.

- `server/`: Node/Express backend that runs `yt-dlp` + `ffmpeg` with request queueing and auto-cleanup.
- `client/`: Complete built-in React Native (Expo SDK 58) mobile application with dark mode UI, live server status indicator, and dynamic IP configuration.

> **Note:** Only download content you own, that is Creative Commons, or that you have permission to save. Treat this as a personal-use utility.

---

## 🚀 Quick Start (Single Terminal)

Install the server's TikTok photo extractor fallback in the Python environment used to run Tonedrop.

```bash
python -m pip install -r server/requirements.txt
```

The server looks for `gallery-dl` on `PATH` and can also run it as a Python module. Set `GALLERY_DL_PATH` if the executable is installed elsewhere. Keep `ffmpeg` on `PATH` for validating downloaded photos and converting audio and video.

You can run **both the backend and the React Native app together in a single terminal** from the project root:

```bash
npm start
```

This starts:
- 🔵 `[server]` on `http://0.0.0.0:3000`
- 🟣 `[client]` Expo Metro bundler with interactive QR code and keys (`w` for web, `a` for android)

---

## 📶 Wi-Fi vs. Mobile Data (Cellular 4G/5G)

### Mode 1: When your phone is on the **Same Wi-Fi** as your PC
1. Run `npm start`.
2. Scan the QR code in your terminal with **Expo Go**.
3. In Tonedrop, the server is already configured to your local LAN IP (`http://10.0.9.36:3000`).
4. Top status shows 🟢 **Server Online**!

### Mode 2: When your phone is on **Mobile Data (4G/5G)**
Cellular networks cannot reach local private IPs (like `10.x.x.x` or `192.168.x.x`) because of home router firewalls. To use Tonedrop over mobile data:

1. **Sign in to Expo once**:
   ```bash
   cd client
   npx expo login
   cd ..
   ```

2. **Start both tunnels from the project root**:
   ```bash
   npm start tunnel
   ```
   Wait for the Expo QR code and scan it with **Expo Go**. Keep the terminal open and copy the printed **Backend Public Tunnel** URL. You can also run `npm run tunnel`.

3. **In the Tonedrop Mobile App**:
   - Tap the **Server Status** pill at the top right.
   - Paste the public HTTPS tunnel URL into the input field.
   - Tap **Save** and **Test Ping** → 🟢 **Server Online** over mobile data!

To select the legacy ngrok provider for Expo, run `npm start tunnel ngrok`.

> 💡 **Permanent Mobile Data Solution (Cloud Hosting)**:
> If you deploy `server/` to a free or cheap cloud platform (like Render, Railway, Fly.io, or a VPS), your backend will have a permanent 24/7 public HTTPS URL (e.g. `https://my-tonedrop.onrender.com`). Then it works anywhere on Wi-Fi and mobile data without keeping your PC on!

---

## 🛠️ Alternative: Run in Separate Terminals

If you prefer separate logs:

### Terminal 1: Backend
```bash
cd server
npm start
```
*Health check:* `http://localhost:3000/health` → `{"ok":true}`

### Terminal 2: React Native App
```bash
cd client
npx expo start
```

---

## How It Works

1. **Paste Link**: Copy a link from YouTube or TikTok, open Tonedrop and tap **Paste**.
2. **Choose Format**: Once the link is verified, select **MP3** or **MP4** for a video. For a TikTok photo post, swipe through the carousel, select the photos you want, and tap **Download Selected Images**.
3. **Download**: Tap **Download**.
   - Button shows `"Preparing on the server…"` while the backend transcodes the media.
   - Button shows `"Downloading 42%…"` with an active progress bar as the file streams to the phone.
4. **Save**:
   - **TikTok photos**: Saved in their original format and resolution to your phone’s photo gallery.
   - **MP4**: Saved to your device's Photo Gallery (`expo-media-library`).
   - **MP3 (Android)**: Saved to your device's Media/Music storage.
   - **MP3 (iOS)**: Opens native iOS Share Sheet so you can tap *"Save to Files"* or send to your favorite audio player.

### Android gallery saves

On Android 11 and later, Tonedrop adds downloaded photos and videos through scoped storage. Older Android versions may ask for write access. If a save fails, Tonedrop keeps the verified local copy. Tap **Retry Save to Gallery** to try again without another download, even after restarting the app.

Use an Expo Go release compatible with SDK 58. If Expo Go reports that gallery saving is unavailable, update Expo Go or use a Tonedrop development build. A development build is required to test changes to the app’s Android permission manifest.

## Background downloads

- **Android 10 and later:** From `client`, run `npm run android:native` with a JDK, Android SDK, and an attached device or emulator. It builds the Expo app with the local `tonedrop-downloads` module. Expo Go uses the existing downloader because it does not contain this module. Android uses the `com.tonedrop.app` package and `tonedrop://downloads` notification links.
- **Download manager:** Queue a link or a photo selection, then open **Downloads**. Set the concurrent download limit from one to three. Android progress notifications use the system theme, the Tonedrop accent color, and actual phone transfer bytes. Allow notifications to see their progress and controls. Completed files open in Tonedrop’s player or viewer.
- **Pause and retry:** Pause stops the phone transfer while the server can finish preparing media. Resume uses the existing byte range when the server still has the same file. If gallery saving fails, Retry uses the verified local copy. Network loss triggers reconnect attempts while Android allows the service to run.
- **iOS:** Use `npm run ios:native` on macOS with Xcode. Expo FileSystem schedules the active file transfer in a native background URLSession. Server conversions continue separately. Starting later queue items, restoring a stopped task, and gallery saving can require reopening the app. iOS uses its own notification layout and does not use the Android native download manager.
- **Server storage:** Background jobs and prepared files are retained for 24 hours after completion, failure, or cancellation. The default is `server/tmp`. Set `TONEDROP_JOB_DIR` to a persistent directory to retain them across deployments. A server restart restores completed jobs and restarts interrupted conversions with the same job IDs.
- **OS limits:** Android can suspend transfers under battery restrictions and limits foreground `dataSync` service time on recent versions. Reopen Tonedrop after a force-stop, reboot, or service timeout to continue queued jobs. iOS cancels background sessions when the user force-quits the app. Reopening can restart a transfer if the OS discarded its resume data.

# KiranaSetu POS — Android Offline App & APK Guide

This project package contains the complete KiranaSetu POS source code, Capacitor Android configuration, offline PWA assets, and one-command APK build scripts.

> **Important:** Private server secrets (such as `GEMINI_API_KEY`) are never included in this ZIP. Offline billing, inventory, Udhar khata, GST reports, thermal printing, barcode scanning, and local IndexedDB backups work 100% offline with zero server required.

---

## Option 1 — Instant Offline Install on Android (Fastest, No PC Needed)

1. Open your published KiranaSetu POS link in **Google Chrome** on your Android phone.
2. Tap the **⋮** menu (top right) → **Install app** (or **Add to Home screen**).
3. Once installed, KiranaSetu opens full-screen from your app drawer and works offline.

---

## Option 2 — Generate a Signed `.apk` Online via PWABuilder (~1 Min, No PC Needed)

1. Go to **https://www.pwabuilder.com/** and paste your published `https://` KiranaSetu POS URL.
2. Click **Package for stores → Android → Generate** to download your signed `.apk` (and `.aab` for Google Play).
3. Host that `.apk` (e.g. GitHub Release or Drive) and paste its `https://` link inside **Settings → Multi-Device Sync & Security → Direct APK Download URL** to activate the one-tap **Download KiranaSetu-POS.apk** button and QR code for all store phones.

---

## Option 3 — Build an `.apk` Automatically in the Cloud (GitHub Actions)

1. Extract this ZIP and upload all files to a new **GitHub** repository (keep the hidden `.github/workflows/build-android-apk.yml` file).
2. Open the **Actions** tab on GitHub → select **Build Android APK** → click **Run workflow**.
3. When the build finishes (~3–5 minutes), download the **`KiranaSetu-POS-Android-APK`** artifact ZIP.
4. Extract `app-debug.apk`, transfer it to your Android phone, and tap to install.

---

## Option 4 — Build an `.apk` on Your Computer (Android Studio / Capacitor)

### Requirements
- **Node.js 20+**
- **Java JDK 21**
- **Android Studio** (with Android SDK installed)

### One-Command Build
- **Windows:** Double-click `scripts\build-android.bat`
- **macOS / Linux:** Run `bash scripts/build-android.sh`

Your installable APK will be saved to:
```
android/app/build/outputs/apk/debug/app-debug.apk
```

### Open in Android Studio (for custom icons or Play Store AAB release)
```bash
npm install --legacy-peer-deps
npm run build
npm install --no-save @capacitor/core @capacitor/cli @capacitor/android
npx cap add android
npx cap sync android
npx cap open android
```

In Android Studio, use **Build → Build Bundle(s) / APK(s) → Build APK(s)** (or **Generate Signed Bundle / APK** for Google Play).

---

## App Identifiers (pre-configured in `capacitor.config.json`)
- **App Name:** KiranaSetu POS
- **Package ID:** `com.kiranasetu.pos`
- **Web Bundle Dir:** `dist`
- **Included Icons:** `public/pwa-192x192.png`, `public/pwa-512x512.png`, `public/pwa-maskable-512x512.png`

---

## Moving Your Store Data to the Android App
1. On your current PC or phone, open **Settings → Multi-Device Sync & Security** (or **Install App → Share Data**) and tap **Download JSON / Share Backup**.
2. On your Android app, tap **Smart Merge** (or **Restore JSON**) and select that file.

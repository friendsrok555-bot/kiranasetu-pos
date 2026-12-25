#!/usr/bin/env bash
set -euo pipefail

echo "=== KiranaSetu POS — Android APK Builder ==="
echo "1/4 Installing web dependencies..."
npm install --legacy-peer-deps

echo "2/4 Building offline web bundle (dist/)..."
npm run build

echo "3/4 Preparing Capacitor Android project..."
npm install --no-save @capacitor/core @capacitor/cli @capacitor/android
if [ ! -d "android" ]; then
  npx cap add android
fi
npx cap sync android

echo "4/4 Building debug APK..."
cd android
chmod +x gradlew
./gradlew assembleDebug

echo ""
echo "DONE! Your Android APK is ready at:"
echo "  android/app/build/outputs/apk/debug/app-debug.apk"
echo "Copy it to your Android phone and tap to install offline."

@echo off
setlocal enabledelayedexpansion

echo === KiranaSetu POS — Android APK Builder ===
echo 1/4 Installing web dependencies...
call npm install --legacy-peer-deps
if errorlevel 1 exit /b 1

echo 2/4 Building offline web bundle (dist/)...
call npm run build
if errorlevel 1 exit /b 1

echo 3/4 Preparing Capacitor Android project...
call npm install --no-save @capacitor/core @capacitor/cli @capacitor/android
if errorlevel 1 exit /b 1

if not exist "android" (
  call npx cap add android
  if errorlevel 1 exit /b 1
)
call npx cap sync android
if errorlevel 1 exit /b 1

echo 4/4 Building debug APK...
cd android
call gradlew.bat assembleDebug
if errorlevel 1 exit /b 1

echo.
echo DONE! Your Android APK is ready at:
echo   android\app\build\outputs\apk\debug\app-debug.apk
echo Copy it to your Android phone and tap to install offline.
pause

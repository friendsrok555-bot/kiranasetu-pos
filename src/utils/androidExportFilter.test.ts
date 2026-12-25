import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildPwaBuilderUrl,
  formatExportSize,
  normalizeExportPath,
  shouldIncludeExportFile,
  shouldSkipExportDir,
  validateApkDownloadUrl,
  validatePublicAppOrigin,
} from './androidExportFilter';

test('normalizes Windows and leading slashes cleanly', () => {
  assert.equal(normalizeExportPath('./src\\App.tsx'), 'src/App.tsx');
  assert.equal(normalizeExportPath('/public/manifest.webmanifest'), 'public/manifest.webmanifest');
});

test('includes required Android packaging, source, and PWA assets', () => {
  assert.equal(shouldIncludeExportFile('capacitor.config.json'), true);
  assert.equal(shouldIncludeExportFile('BUILD_ANDROID_APK.md'), true);
  assert.equal(shouldIncludeExportFile('.github/workflows/build-android-apk.yml'), true);
  assert.equal(shouldIncludeExportFile('scripts/build-android.sh'), true);
  assert.equal(shouldIncludeExportFile('scripts/build-android.bat'), true);
  assert.equal(shouldIncludeExportFile('package.json'), true);
  assert.equal(shouldIncludeExportFile('.env.example'), true);
  assert.equal(shouldIncludeExportFile('src/App.tsx'), true);
  assert.equal(shouldIncludeExportFile('public/manifest.webmanifest'), true);
  assert.equal(shouldIncludeExportFile('public/pwa-512x512.png'), true);
});

test('strictly excludes secrets, dependencies, VCS, binaries, and scratch artifacts', () => {
  assert.equal(shouldIncludeExportFile('.env'), false);
  assert.equal(shouldIncludeExportFile('.env.local'), false);
  assert.equal(shouldIncludeExportFile('.env.production'), false);
  assert.equal(shouldIncludeExportFile('node_modules/react/index.js'), false);
  assert.equal(shouldIncludeExportFile('.git/config'), false);
  assert.equal(shouldIncludeExportFile('.aistudio/artifacts/shot.png'), false);
  assert.equal(shouldIncludeExportFile('.playwright-cli/r1.png'), false);
  assert.equal(shouldIncludeExportFile('public/assets/aistudio/WhatsApp_Video.mp4'), false);
  assert.equal(shouldIncludeExportFile('signing/release.keystore'), false);
  assert.equal(shouldIncludeExportFile('certs/private.pem'), false);
  assert.equal(shouldIncludeExportFile('old-backup.zip'), false);
  assert.equal(shouldIncludeExportFile('public/downloads/kiranasetu-pos.apk'), false);
  assert.equal(shouldIncludeExportFile('releases/app.aab'), false);
});

test('skips excluded directories early', () => {
  assert.equal(shouldSkipExportDir('node_modules'), true);
  assert.equal(shouldSkipExportDir('.git'), true);
  assert.equal(shouldSkipExportDir('.aistudio'), true);
  assert.equal(shouldSkipExportDir('public/assets/aistudio'), true);
  assert.equal(shouldSkipExportDir('src/components'), false);
  assert.equal(shouldSkipExportDir('.github/workflows'), false);
});

test('formats export sizes cleanly', () => {
  assert.equal(formatExportSize(0), '0 KB');
  assert.equal(formatExportSize(512), '512 B');
  assert.equal(formatExportSize(2048), '2.0 KB');
  assert.equal(formatExportSize(5 * 1024 * 1024), '5.0 MB');
});

test('validates direct APK download URLs strictly', () => {
  assert.equal(validateApkDownloadUrl('https://github.com/org/repo/releases/download/v1/app.apk').valid, true);
  assert.equal(validateApkDownloadUrl('/api/export/android-apk').valid, true);
  assert.equal(validateApkDownloadUrl('http://example.com/app.apk').valid, false);
  assert.equal(validateApkDownloadUrl('javascript:alert(1)').valid, false);
  assert.equal(validateApkDownloadUrl('data:text/html,hi').valid, false);
  assert.equal(validateApkDownloadUrl('').valid, false);
});

test('builds PWABuilder packaging URL safely for public HTTPS origins only', () => {
  assert.equal(
    buildPwaBuilderUrl('https://example.run.app/'),
    'https://www.pwabuilder.com/?site=https%3A%2F%2Fexample.run.app',
  );
  assert.equal(buildPwaBuilderUrl('http://localhost:3000'), 'https://www.pwabuilder.com/');
  assert.equal(buildPwaBuilderUrl('https://localhost:3000'), 'https://www.pwabuilder.com/');
});

test('validatePublicAppOrigin blocks private, loopback, metadata, and non-HTTPS URLs', () => {
  assert.deepEqual(validatePublicAppOrigin('https://kiranasetu.example.com/app?x=1'), {
    valid: true,
    origin: 'https://kiranasetu.example.com',
  });
  assert.equal(validatePublicAppOrigin('http://kiranasetu.example.com').valid, false);
  assert.equal(validatePublicAppOrigin('https://localhost:3000').valid, false);
  assert.equal(validatePublicAppOrigin('https://127.0.0.1').valid, false);
  assert.equal(validatePublicAppOrigin('https://169.254.169.254/latest').valid, false);
  assert.equal(validatePublicAppOrigin('https://10.0.0.5').valid, false);
  assert.equal(validatePublicAppOrigin('https://192.168.1.1').valid, false);
  assert.equal(validatePublicAppOrigin('https://172.16.0.1').valid, false);
  assert.equal(validatePublicAppOrigin('https://internal.local').valid, false);
});

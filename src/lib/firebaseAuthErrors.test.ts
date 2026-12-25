import assert from 'node:assert/strict';
import test from 'node:test';
import { formatGoogleAuthError } from './firebaseAuthErrors.ts';

test('formatGoogleAuthError explains auth/popup-closed-by-user calmly with embedded hint', () => {
  const embedded = formatGoogleAuthError(
    { code: 'auth/popup-closed-by-user', message: 'Firebase: Error (auth/popup-closed-by-user).' },
    { isEmbedded: true },
  );
  assert.equal(embedded.code, 'auth/popup-closed-by-user');
  assert.equal(embedded.isDismissed, true);
  assert.equal(embedded.suggestNewTab, true);
  assert.match(embedded.message, /new browser tab/i);

  const standalone = formatGoogleAuthError(
    { code: 'auth/popup-closed-by-user', message: 'Firebase: Error (auth/popup-closed-by-user).' },
    { isEmbedded: false },
  );
  assert.equal(standalone.isDismissed, true);
  assert.match(standalone.message, /cancelled before finishing/i);
});

test('formatGoogleAuthError handles popup-blocked, cancelled-popup-request, unauthorized-domain, and operation-not-allowed', () => {
  const blocked = formatGoogleAuthError(
    { code: 'auth/popup-blocked' },
    { hostname: 'shop.example.com' },
  );
  assert.equal(blocked.suggestNewTab, true);
  assert.match(blocked.message, /shop\.example\.com/);

  const cancelled = formatGoogleAuthError({ code: 'auth/cancelled-popup-request' });
  assert.equal(cancelled.isDismissed, true);
  assert.match(cancelled.message, /already open/i);

  const unauthorized = formatGoogleAuthError(
    { code: 'auth/unauthorized-domain' },
    { hostname: 'preview.app', projectId: 'my-proj' },
  );
  assert.match(unauthorized.message, /Authorized domains/);
  assert.match(unauthorized.message, /my-proj/);

  const disabled = formatGoogleAuthError(
    { code: 'auth/operation-not-allowed' },
    { projectId: 'my-proj' },
  );
  assert.match(disabled.message, /Sign-in method/);
});

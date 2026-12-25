export interface FormattedAuthError {
  code: string;
  message: string;
  isDismissed: boolean;
  suggestNewTab: boolean;
}

export function extractAuthErrorCode(error: unknown): string {
  if (!error || typeof error !== 'object') return '';
  const code = (error as { code?: unknown }).code;
  return typeof code === 'string' ? code : '';
}

export function formatGoogleAuthError(
  error: unknown,
  context: {
    isEmbedded?: boolean;
    hostname?: string;
    projectId?: string;
    forDrive?: boolean;
  } = {},
): FormattedAuthError {
  const code = extractAuthErrorCode(error);
  const rawMessage = error instanceof Error ? error.message : String(error ?? '');
  const isEmbedded = Boolean(context.isEmbedded);
  const hostname = context.hostname || 'this domain';
  const projectId = context.projectId || 'your Firebase project';
  const action = context.forDrive ? 'Google Drive connection' : 'Google sign-in';

  if (
    code === 'auth/popup-closed-by-user' ||
    rawMessage.includes('auth/popup-closed-by-user')
  ) {
    return {
      code: 'auth/popup-closed-by-user',
      isDismissed: true,
      suggestNewTab: true,
      message: isEmbedded
        ? `${action} popup closed before finishing. Embedded preview windows often block or close Google popups—open this app in a new browser tab and try again.`
        : `${action} was cancelled before finishing. Please try again and keep the Google window open until it completes.`,
    };
  }

  if (
    code === 'auth/cancelled-popup-request' ||
    rawMessage.includes('auth/cancelled-popup-request')
  ) {
    return {
      code: 'auth/cancelled-popup-request',
      isDismissed: true,
      suggestNewTab: false,
      message: `Another ${action.toLowerCase()} window was already open. Please close extra popups and try again.`,
    };
  }

  if (code === 'auth/popup-blocked' || rawMessage.includes('auth/popup-blocked')) {
    return {
      code: 'auth/popup-blocked',
      isDismissed: false,
      suggestNewTab: true,
      message: `Your browser blocked the ${action.toLowerCase()} popup. Allow popups for ${hostname} or open this app in a new browser tab and retry.`,
    };
  }

  if (
    code === 'auth/unauthorized-domain' ||
    rawMessage.includes('auth/unauthorized-domain')
  ) {
    return {
      code: 'auth/unauthorized-domain',
      isDismissed: false,
      suggestNewTab: false,
      message: `${hostname} is not listed under Firebase Console → Authentication → Settings → Authorized domains for project ${projectId}.`,
    };
  }

  if (
    code === 'auth/operation-not-allowed' ||
    rawMessage.includes('auth/operation-not-allowed')
  ) {
    return {
      code: 'auth/operation-not-allowed',
      isDismissed: false,
      suggestNewTab: false,
      message: `Google sign-in is not enabled yet in Firebase Console → Authentication → Sign-in method for project ${projectId}.`,
    };
  }

  if (
    code === 'auth/network-request-failed' ||
    rawMessage.includes('auth/network-request-failed')
  ) {
    return {
      code: 'auth/network-request-failed',
      isDismissed: false,
      suggestNewTab: false,
      message: `Could not reach Google sign-in right now. Check your internet connection and try again.`,
    };
  }

  if (
    code === 'auth/account-exists-with-different-credential' ||
    rawMessage.includes('auth/account-exists-with-different-credential')
  ) {
    return {
      code: 'auth/account-exists-with-different-credential',
      isDismissed: false,
      suggestNewTab: false,
      message: `This email is already linked to a different sign-in method. Please sign in with the method you used earlier.`,
    };
  }

  return {
    code,
    isDismissed: false,
    suggestNewTab: isEmbedded,
    message: rawMessage || `${action} failed. Please try again.`,
  };
}

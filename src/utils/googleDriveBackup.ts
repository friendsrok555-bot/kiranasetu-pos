export interface DriveBackupFile {
  id: string;
  name: string;
  size?: string;
  modifiedTime?: string;
}

export class DriveAuthError extends Error {
  status: number;
  constructor(message: string, status = 401) {
    super(message);
    this.name = 'DriveAuthError';
    this.status = status;
  }
}

interface GoogleApiErrorBody {
  error?: {
    message?: string;
    status?: string;
    errors?: Array<{ reason?: string; message?: string }>;
  };
}

async function handleDriveResponse(res: Response) {
  if (res.status === 401) {
    throw new DriveAuthError('Google Drive session expired. Please reconnect Google Drive.', 401);
  }
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    let parsed: GoogleApiErrorBody | null = null;
    try {
      parsed = errText ? (JSON.parse(errText) as GoogleApiErrorBody) : null;
    } catch {
      parsed = null;
    }
    const reason = parsed?.error?.errors?.[0]?.reason || '';
    const apiMessage = parsed?.error?.message || errText || res.statusText;
    const lowerMsg = apiMessage.toLowerCase();

    if (res.status === 403) {
      if (
        reason === 'accessNotConfigured' ||
        lowerMsg.includes('has not been used in project') ||
        lowerMsg.includes('drive api') && lowerMsg.includes('disabled')
      ) {
        throw new Error(
          `Google Drive API is not enabled for this Google Cloud project. Enable "Google Drive API" in Google Cloud Console and retry. (${apiMessage})`,
        );
      }
      if (
        reason === 'insufficientPermissions' ||
        lowerMsg.includes('insufficient authentication scopes') ||
        lowerMsg.includes('access_token_scope_insufficient')
      ) {
        throw new DriveAuthError(
          'Google Drive permission was not granted. Click Connect Google Drive again and allow the Google Drive access checkbox.',
          403,
        );
      }
      if (
        reason === 'storageQuotaExceeded' ||
        reason === 'userRateLimitExceeded' ||
        reason === 'rateLimitExceeded'
      ) {
        throw new Error(`Google Drive error (403): ${apiMessage}`);
      }
      throw new DriveAuthError(`Google Drive access denied (403): ${apiMessage}`, 403);
    }

    throw new Error(`Google Drive API error (${res.status}): ${apiMessage}`);
  }
  return res;
}

export async function listDriveBackupFiles(accessToken: string): Promise<DriveBackupFile[]> {
  const query = encodeURIComponent("name contains 'kiranasetu_backup_' and trashed = false");
  const url = `https://www.googleapis.com/drive/v3/files?q=${query}&fields=files(id,name,size,modifiedTime)&orderBy=modifiedTime%20desc&pageSize=15`;
  const res = await fetch(url, {
    headers: {
      Authorization: `Bearer ${accessToken}`,
    },
  });
  await handleDriveResponse(res);
  const data = (await res.json()) as { files?: DriveBackupFile[] };
  return data.files || [];
}

export async function uploadNewDriveBackup(
  accessToken: string,
  fileName: string,
  jsonContent: string,
): Promise<DriveBackupFile> {
  const boundary = `-------kiranasetu${Date.now()}`;
  const metadata = {
    name: fileName,
    mimeType: 'application/json',
    description: 'KiranaSetu POS Offline-First Store Backup Snapshot',
  };

  const multipartBody =
    `--${boundary}\r\n` +
    'Content-Type: application/json; charset=UTF-8\r\n\r\n' +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    'Content-Type: application/json\r\n\r\n' +
    `${jsonContent}\r\n` +
    `--${boundary}--`;

  const res = await fetch(
    'https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,name,size,modifiedTime',
    {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': `multipart/related; boundary=${boundary}`,
      },
      body: multipartBody,
    },
  );
  await handleDriveResponse(res);
  return (await res.json()) as DriveBackupFile;
}

export async function overwriteDriveBackup(
  accessToken: string,
  fileId: string,
  jsonContent: string,
): Promise<DriveBackupFile> {
  const res = await fetch(
    `https://www.googleapis.com/upload/drive/v3/files/${encodeURIComponent(fileId)}?uploadType=media&fields=id,name,size,modifiedTime`,
    {
      method: 'PATCH',
      headers: {
        Authorization: `Bearer ${accessToken}`,
        'Content-Type': 'application/json',
      },
      body: jsonContent,
    },
  );
  await handleDriveResponse(res);
  return (await res.json()) as DriveBackupFile;
}

export async function downloadDriveBackup(
  accessToken: string,
  fileId: string,
): Promise<string> {
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}?alt=media`,
    {
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  );
  await handleDriveResponse(res);
  return res.text();
}

export async function deleteDriveBackupFile(
  accessToken: string,
  fileId: string,
): Promise<void> {
  const res = await fetch(
    `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(fileId)}`,
    {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${accessToken}`,
      },
    },
  );
  await handleDriveResponse(res);
}

import { getValidGoogleToken, AuthError } from './firebaseAuth.js';
import { clearGoogleSession } from './storage.js';

const DRIVE_API = 'https://www.googleapis.com/drive/v3';
const DRIVE_UPLOAD_API = 'https://www.googleapis.com/upload/drive/v3';

export const SUPPORTED_DRIVE_MIMES = [
  'application/vnd.google-apps.document',
  'application/pdf',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/msword',
  'text/plain',
  'application/rtf',
  'text/rtf',
  'text/markdown',
  'text/html'
];

export const GOOGLE_DOC_MIME = 'application/vnd.google-apps.document';
export const DOCX_MIME = 'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

export function extractDriveFileIdFromUrl(url) {
  if (!url || typeof url !== 'string') return null;

  const docMatch = url.match(/https?:\/\/docs\.google\.com\/document\/d\/([a-zA-Z0-9_-]+)/);
  if (docMatch) return { fileId: docMatch[1], kind: 'google-doc' };

  const driveFileMatch = url.match(/https?:\/\/drive\.google\.com\/file\/d\/([a-zA-Z0-9_-]+)/);
  if (driveFileMatch) return { fileId: driveFileMatch[1], kind: 'drive-file' };

  const openIdMatch = url.match(/https?:\/\/(?:drive|docs)\.google\.com\/open\?[^#]*\bid=([a-zA-Z0-9_-]+)/);
  if (openIdMatch) return { fileId: openIdMatch[1], kind: 'drive-file' };

  return null;
}

async function driveFetch(url, options = {}) {
  const token = getValidGoogleToken();
  const headers = {
    Authorization: `Bearer ${token}`,
    ...(options.headers || {})
  };
  const res = await fetch(url, { ...options, headers });

  if (res.status === 401) {
    clearGoogleSession();
    throw new AuthError('AUTH_EXPIRED', 'Google session expired. Click "Sign in with Google" to reconnect.');
  }

  if (!res.ok) {
    let message = `Google Drive API error (${res.status})`;
    try {
      const errData = await res.json();
      if (errData?.error?.message) message = errData.error.message;
    } catch {
      // ignore
    }
    throw new Error(message);
  }
  return res;
}

export async function listDriveFiles({ query = '', filter = 'all', pageToken = '' } = {}) {
  const clauses = ['trashed = false'];

  if (filter === 'gdoc') {
    clauses.push(`mimeType = '${GOOGLE_DOC_MIME}'`);
  } else if (filter === 'pdf') {
    clauses.push(`mimeType = 'application/pdf'`);
  } else if (filter === 'word') {
    clauses.push(`(mimeType = '${DOCX_MIME}' or mimeType = 'application/msword')`);
  } else {
    const mimeQuery = SUPPORTED_DRIVE_MIMES.map((m) => `mimeType = '${m}'`).join(' or ');
    clauses.push(`(${mimeQuery})`);
  }

  const trimmed = query.trim();
  if (trimmed) {
    const safe = trimmed.replace(/\\/g, '\\\\').replace(/'/g, "\\'");
    clauses.push(`name contains '${safe}'`);
  }

  const url = new URL(`${DRIVE_API}/files`);
  url.searchParams.set('q', clauses.join(' and '));
  url.searchParams.set('pageSize', '25');
  url.searchParams.set('orderBy', 'modifiedTime desc');
  url.searchParams.set('fields', 'nextPageToken,files(id,name,mimeType,modifiedTime,size,iconLink,webViewLink)');
  url.searchParams.set('supportsAllDrives', 'true');
  url.searchParams.set('includeItemsFromAllDrives', 'true');
  if (pageToken) {
    url.searchParams.set('pageToken', pageToken);
  }

  const res = await driveFetch(url.toString());
  return res.json();
}

export async function getFileMetadata(fileId) {
  const url = new URL(`${DRIVE_API}/files/${encodeURIComponent(fileId)}`);
  url.searchParams.set('fields', 'id,name,mimeType,size,webViewLink,modifiedTime');
  url.searchParams.set('supportsAllDrives', 'true');
  const res = await driveFetch(url.toString());
  return res.json();
}

export async function downloadDriveFile(fileMeta) {
  const { id, name, mimeType } = fileMeta;

  if (mimeType === GOOGLE_DOC_MIME) {
    const exportUrl = `${DRIVE_API}/files/${encodeURIComponent(id)}/export?mimeType=${encodeURIComponent(DOCX_MIME)}`;
    const res = await driveFetch(exportUrl);
    const arrayBuffer = await res.arrayBuffer();
    return {
      arrayBuffer,
      name: name.endsWith('.docx') ? name : `${name}.docx`,
      mimeType: DOCX_MIME
    };
  }

  const downloadUrl = `${DRIVE_API}/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`;
  const res = await driveFetch(downloadUrl);
  const arrayBuffer = await res.arrayBuffer();
  return { arrayBuffer, name, mimeType };
}

function buildMultipartBody(metadata, fileBlobOrBuffer, contentType) {
  const boundary = `-------doc2form-${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const metaPart =
    `--${boundary}\r\n` +
    `Content-Type: application/json; charset=UTF-8\r\n\r\n` +
    `${JSON.stringify(metadata)}\r\n` +
    `--${boundary}\r\n` +
    `Content-Type: ${contentType || 'application/octet-stream'}\r\n\r\n`;
  const closingPart = `\r\n--${boundary}--`;

  const body = new Blob([metaPart, fileBlobOrBuffer, closingPart]);
  return {
    body,
    contentTypeHeader: `multipart/related; boundary=${boundary}`
  };
}

export async function uploadFileToDrive(file, { convertToGoogleDoc = false } = {}) {
  const metadata = { name: file.name };
  if (convertToGoogleDoc) {
    metadata.mimeType = GOOGLE_DOC_MIME;
  }

  const { body, contentTypeHeader } = buildMultipartBody(
    metadata,
    file,
    file.type || 'application/octet-stream'
  );

  const url = `${DRIVE_UPLOAD_API}/files?uploadType=multipart&fields=id,name,mimeType,webViewLink,modifiedTime`;
  const res = await driveFetch(url, {
    method: 'POST',
    headers: { 'Content-Type': contentTypeHeader },
    body
  });
  return res.json();
}

export async function deleteDriveFile(fileId) {
  await driveFetch(`${DRIVE_API}/files/${encodeURIComponent(fileId)}`, {
    method: 'DELETE'
  });
}

export async function uploadAndConvertToGoogleDoc(file, { keepInDrive = false } = {}) {
  const uploaded = await uploadFileToDrive(file, { convertToGoogleDoc: true });
  try {
    const exported = await downloadDriveFile({
      id: uploaded.id,
      name: uploaded.name || file.name,
      mimeType: GOOGLE_DOC_MIME
    });
    return {
      ...exported,
      driveFileId: keepInDrive ? uploaded.id : null,
      webViewLink: keepInDrive ? uploaded.webViewLink : null
    };
  } finally {
    if (!keepInDrive && uploaded?.id) {
      deleteDriveFile(uploaded.id).catch(() => {});
    }
  }
}

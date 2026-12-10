// UploadThing storage client — object storage for driver compliance documents.
//
// The token (UPLOADTHING_TOKEN) encodes the app id, region, and API secret;
// presigned ingest URLs are computed locally from it, so uploads never proxy
// through this server. Documents are PRIVATE: nothing is world-readable —
// reviewers access files only through /api/drivers/documents/[id]/file, which
// redirects to a short-lived signed URL after an ownership check.
//
// Without a token, upload attempts return 503 with an operator hint instead of
// crashing — the rest of the compliance flow (numbers, expiry, status) still
// works and the missing scan can be attached once storage is configured.

import { UTApi } from 'uploadthing/server';

/** Is real object storage configured for this environment? */
export function isStorageConfigured(): boolean {
  return Boolean(process.env.UPLOADTHING_TOKEN && process.env.UPLOADTHING_TOKEN.trim().length > 0);
}

let _utapi: UTApi | null = null;

/** Shared UTApi instance. Throws ONLY if called while unconfigured. */
export function getStorageClient(): UTApi {
  if (!isStorageConfigured()) {
    throw new Error('STORAGE_NOT_CONFIGURED');
  }
  if (!_utapi) {
    _utapi = new UTApi();
  }
  return _utapi;
}

/** Bounds for compliance document scans. */
export const DOCUMENT_UPLOAD_MAX_BYTES = 10 * 1024 * 1024; // 10 MB
export const DOCUMENT_ALLOWED_MIME = [
  'application/pdf',
  'image/jpeg',
  'image/png',
  'image/webp',
  'image/heic', // iPhone camera default
] as const;

export function isAllowedDocumentMime(mime: string): boolean {
  return (DOCUMENT_ALLOWED_MIME as readonly string[]).includes(mime);
}

export type StoredDocument = {
  /** UploadThing file key — the ONLY durable reference stored in our DB. */
  fileKey: string;
  /** Display URL (may expire; always prefer re-signing from the key). */
  ufsUrl: string;
  fileName: string;
  fileSize: number;
};

/** Upload a document scan to private object storage. */
export async function uploadDocumentFile(file: File): Promise<StoredDocument> {
  if (!isAllowedDocumentMime(file.type)) {
    throw new Error(`Unsupported file type ${file.type || 'unknown'} — use PDF, JPEG, PNG, WebP, or HEIC`);
  }
  if (file.size > DOCUMENT_UPLOAD_MAX_BYTES) {
    throw new Error(`File too large (${Math.round(file.size / 1024 / 1024)} MB) — the limit is 10 MB`);
  }

  const utapi = getStorageClient();
  const result = await utapi.uploadFiles(file);
  if (!result.data) {
    const detail = result.error?.message ?? 'unknown storage error';
    throw new Error(`Upload failed: ${detail}`);
  }
  return {
    fileKey: result.data.key,
    ufsUrl: result.data.ufsUrl ?? result.data.url,
    fileName: result.data.name,
    fileSize: result.data.size,
  };
}

/**
 * A short-lived signed URL for a stored document. Private files are not
 * addressable without a signature; the DB never stores these — mint per view.
 */
export async function signDocumentUrl(fileKey: string, expiresInS = 300): Promise<string> {
  const utapi = getStorageClient();
  const { ufsUrl } = await utapi.generateSignedURL(fileKey, { expiresIn: expiresInS });
  return ufsUrl;
}

/** Delete a stored document (used when a driver replaces a rejected scan). */
export async function deleteDocumentFile(fileKey: string): Promise<void> {
  const utapi = getStorageClient();
  await utapi.deleteFiles(fileKey);
}

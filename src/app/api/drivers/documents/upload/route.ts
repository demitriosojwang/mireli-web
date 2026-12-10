import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { requireSession } from '@/lib/server-auth';
import {
  isStorageConfigured,
  uploadDocumentFile,
  DOCUMENT_UPLOAD_MAX_BYTES,
} from '@/lib/storage';
import { REQUIRED_DRIVER_DOCS } from '../route';

export const dynamic = 'force-dynamic';

const ALLOWED_DOC_TYPES = new Set(REQUIRED_DRIVER_DOCS.map(d => d.type));

/**
 * POST /api/drivers/documents/upload
 *
 * Real object-storage upload for driver compliance documents. Accepts
 * multipart/form-data:
 *   file             — the scan/photo (PDF/JPEG/PNG/WebP/HEIC, ≤10 MB)
 *   driverProfileId  — must match the session's driver profile (admins exempt)
 *   type             — one of the REQUIRED_DRIVER_DOCS types
 *   documentNumber   — optional serial number
 *   expiryDate       — optional YYYY-MM-DD
 *
 * The file goes browser → UploadThing (private) via a locally-computed
 * presigned request; this server persists only the file key + metadata.
 * With storage unconfigured, the endpoint answers 503 with an operator hint
 * rather than accepting a document with no real file behind it.
 */
export async function POST(req: NextRequest) {
  const auth = await requireSession();
  if ('res' in auth) return auth.res;
  const session = auth.session;

  if (!isStorageConfigured()) {
    return NextResponse.json(
      {
        error: 'Document storage is not configured on this deployment',
        hint: 'Set UPLOADTHING_TOKEN (from the UploadThing dashboard) to enable document uploads.',
      },
      { status: 503 },
    );
  }

  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    return NextResponse.json({ error: 'Expected multipart/form-data' }, { status: 400 });
  }

  const file = form.get('file');
  const driverProfileId = typeof form.get('driverProfileId') === 'string' ? String(form.get('driverProfileId')) : '';
  const type = typeof form.get('type') === 'string' ? String(form.get('type')) : '';
  const documentNumber = typeof form.get('documentNumber') === 'string' ? String(form.get('documentNumber')).slice(0, 64) : '';
  const expiryDateRaw = typeof form.get('expiryDate') === 'string' ? String(form.get('expiryDate')) : '';

  if (!(file instanceof File)) {
    return NextResponse.json({ error: 'file is required' }, { status: 400 });
  }
  if (!driverProfileId || !type) {
    return NextResponse.json({ error: 'driverProfileId and type are required' }, { status: 400 });
  }
  if (!ALLOWED_DOC_TYPES.has(type)) {
    return NextResponse.json({ error: `Unknown document type: ${type}` }, { status: 400 });
  }

  // Ownership: a driver may only submit documents for their own profile.
  const isAdmin = session.user.permissions.includes('admin:read:all');
  if (!isAdmin && session.user.driverProfileId !== driverProfileId) {
    return NextResponse.json({ error: 'You can only submit documents for yourself' }, { status: 403 });
  }

  if (file.size <= 0) {
    return NextResponse.json({ error: 'File is empty' }, { status: 400 });
  }
  if (file.size > DOCUMENT_UPLOAD_MAX_BYTES) {
    return NextResponse.json({ error: 'File exceeds the 10 MB limit' }, { status: 413 });
  }

  try {
    // Browser → storage (presigned, private). Returns { fileKey, ufsUrl, ... }.
    const stored = await uploadDocumentFile(file);

    // Best-effort: replace-then-delete semantics for superseded scans.
    const previous = await db.$queryRawUnsafe<Array<{ id: string; fileKey: string | null }>>(
      `SELECT "id", "fileKey" FROM "DriverDocument" WHERE "driverProfileId" = ? AND "type" = ? LIMIT 1`,
      driverProfileId,
      type,
    );

    const now = new Date().toISOString();
    const expiryIso = expiryDateRaw ? new Date(expiryDateRaw).toISOString() : null;

    if (previous.length > 0) {
      await db.$executeRawUnsafe(
        `UPDATE "DriverDocument" SET "documentNumber" = ?, "fileKey" = ?, "fileName" = ?, "fileSize" = ?, "fileUrl" = NULL, "status" = 'pending', "expiryDate" = ?, "rejectionReason" = NULL, "verifiedAt" = NULL, "verifiedBy" = NULL, "updatedAt" = ? WHERE "id" = ?`,
        documentNumber,
        stored.fileKey,
        stored.fileName,
        stored.fileSize,
        expiryIso,
        now,
        previous[0].id,
      );
    } else {
      const newId = `doc-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      await db.$executeRawUnsafe(
        `INSERT INTO "DriverDocument" ("id", "driverProfileId", "type", "documentNumber", "fileKey", "fileName", "fileSize", "fileUrl", "status", "expiryDate", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, ?, ?, ?, NULL, 'pending', ?, ?, ?)`,
        newId,
        driverProfileId,
        type,
        documentNumber,
        stored.fileKey,
        stored.fileName,
        stored.fileSize,
        expiryIso,
        now,
        now,
      );
    }

    // Any new submission restarts verification.
    await db.$executeRawUnsafe(
      `UPDATE "DriverProfile" SET "complianceStatus" = 'pending_verification' WHERE "id" = ?`,
      driverProfileId,
    );

    // Audit trail: who submitted what, against which stored object.
    await db.auditLog
      .create({
        data: {
          actorId: session.user.id,
          actorName: session.user.name ?? session.user.id,
          actorRole: session.user.roles[0] ?? 'driver',
          action: 'driver.document.upload',
          entityType: 'document',
          entityId: previous.length > 0 ? previous[0].id : null,
          metadata: JSON.stringify({
            driverProfileId,
            type,
            fileKey: stored.fileKey,
            fileName: stored.fileName,
            fileSize: stored.fileSize,
          }),
        },
      })
      .catch(() => undefined);

    // Delete the superseded file only after the row update committed.
    const staleKey = previous[0]?.fileKey;
    if (staleKey && staleKey !== stored.fileKey) {
      const { deleteDocumentFile } = await import('@/lib/storage');
      await deleteDocumentFile(staleKey).catch(() => undefined);
    }

    return NextResponse.json({
      success: true,
      document: {
        fileKey: stored.fileKey,
        fileName: stored.fileName,
        fileSize: stored.fileSize,
        type,
        status: 'pending',
      },
    });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Upload failed';
    // Storage-side rejections (type/size mismatch at the presigned boundary).
    const status = /Unsupported file type|too large/i.test(message) ? 415 : 500;
    console.error('Document upload error:', err);
    return NextResponse.json({ error: message }, { status });
  }
}

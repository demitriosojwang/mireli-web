import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { requireSession } from '@/lib/server-auth';
import { isStorageConfigured, signDocumentUrl } from '@/lib/storage';

export const dynamic = 'force-dynamic';

const SIGNED_URL_TTL_S = 5 * 60; // long enough to render, short enough to leak harmlessly

/**
 * GET /api/drivers/documents/:id/file
 *
 * Streams a stored compliance document to an authorized viewer via a
 * short-lived signed URL redirect. Authorization mirrors the metadata route:
 * the owning driver, or an admin. The URL is never stored — it is minted per
 * request and expires in 5 minutes.
 */
export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
) {
  const auth = await requireSession();
  if ('res' in auth) return auth.res;

  if (!isStorageConfigured()) {
    return NextResponse.json(
      { error: 'Document storage is not configured on this deployment' },
      { status: 503 },
    );
  }

  const { id } = await params;

  try {
    const rows = await db.$queryRawUnsafe<Array<{
      id: string;
      driverProfileId: string;
      fileKey: string | null;
    }>>(
      `SELECT "id", "driverProfileId", "fileKey" FROM "DriverDocument" WHERE "id" = ? LIMIT 1`,
      id,
    );

    if (rows.length === 0) {
      return NextResponse.json({ error: 'Document not found' }, { status: 404 });
    }

    const doc = rows[0];
    if (!doc.fileKey) {
      return NextResponse.json(
        { error: 'No file attached to this document yet' },
        { status: 404 },
      );
    }

    const isAdmin = auth.session.user.permissions.includes('admin:read:all');
    if (!isAdmin && auth.session.user.driverProfileId !== doc.driverProfileId) {
      return NextResponse.json({ error: 'You cannot view this document' }, { status: 403 });
    }

    const url = await signDocumentUrl(doc.fileKey, SIGNED_URL_TTL_S);
    return NextResponse.redirect(url, 302);
  } catch (err) {
    console.error('Document view error:', err);
    return NextResponse.json({ error: 'Failed to sign document URL' }, { status: 500 });
  }
}

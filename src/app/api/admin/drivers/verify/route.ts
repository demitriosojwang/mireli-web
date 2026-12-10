import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { REQUIRED_DRIVER_DOCS } from '@/app/api/drivers/documents/route';
import { requireRole } from '@/lib/server-auth';
import { isStorageConfigured, signDocumentUrl } from '@/lib/storage';

export async function POST(req: NextRequest) {
  const auth = await requireRole('admin');
  if ('res' in auth) return auth.res;

  try {
    const body = await req.json();
    const { documentId, action, rejectionReason, includeFileUrl } = body;

    if (!documentId || !action) {
      return NextResponse.json({ error: 'documentId and action are required' }, { status: 400 });
    }

    if (action !== 'verify' && action !== 'reject') {
      return NextResponse.json({ error: 'action must be "verify" or "reject"' }, { status: 400 });
    }

    const docs: any[] = await db.$queryRawUnsafe(
      `SELECT * FROM "DriverDocument" WHERE "id" = ? LIMIT 1`,
      documentId
    );

    if (docs.length === 0) {
      return NextResponse.json({ error: 'Document not found' }, { status: 404 });
    }

    const doc = docs[0];
    const now = new Date().toISOString();
    const newStatus = action === 'verify' ? 'verified' : 'rejected';
    const reason = action === 'reject' ? (rejectionReason || 'Document illegible or expired') : null;

    await db.$executeRawUnsafe(
      `UPDATE "DriverDocument" SET "status" = ?, "rejectionReason" = ?, "verifiedAt" = ?, "verifiedBy" = ?, "updatedAt" = ? WHERE "id" = ?`,
      newStatus,
      reason,
      action === 'verify' ? now : null,
      // Attribution comes from the verified session, never the request body
      auth.session.user.name ?? auth.session.user.id,
      now,
      documentId
    );

    // Check if driver now has all 7 mandatory documents verified
    const allDocs: any[] = await db.$queryRawUnsafe(
      `SELECT * FROM "DriverDocument" WHERE "driverProfileId" = ?`,
      doc.driverProfileId
    );

    const isFullyCompliant = REQUIRED_DRIVER_DOCS.every(reqDoc =>
      allDocs.some(d => d.type === reqDoc.type && d.status === 'verified')
    );

    if (isFullyCompliant) {
      await db.$executeRawUnsafe(
        `UPDATE "DriverProfile" SET "complianceStatus" = 'verified', "isVerified" = 1 WHERE "id" = ?`,
        doc.driverProfileId
      );
    } else if (action === 'reject') {
      await db.$executeRawUnsafe(
        `UPDATE "DriverProfile" SET "complianceStatus" = 'rejected' WHERE "id" = ?`,
        doc.driverProfileId
      );
    }

    // Reviewer convenience: mint a short-lived signed URL so the admin can
    // actually look at the scan they are approving. Only when a real file is
    // attached (fileKey present) and storage is configured.
    let fileViewUrl: string | null = null;
    if (includeFileUrl === true && isStorageConfigured() && docs[0]?.fileKey) {
      try {
        fileViewUrl = await signDocumentUrl(docs[0].fileKey, 300);
      } catch {
        fileViewUrl = null; // signing failure must not block the review action
      }
    }

    return NextResponse.json({
      success: true,
      documentId,
      status: newStatus,
      isFullyCompliant,
      fileViewUrl,
      hasStoredFile: Boolean(docs[0]?.fileKey),
    });
  } catch (err: any) {
    console.error('Verify document error:', err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

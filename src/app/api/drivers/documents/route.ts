import { NextRequest, NextResponse } from 'next/server';
import { db } from '@/lib/db';
import { requireSession } from '@/lib/server-auth';
import { isStorageConfigured } from '@/lib/storage';

export const REQUIRED_DRIVER_DOCS = [
  { type: 'national_id', name: 'National ID / Passport', authority: 'Govt of Kenya', required: true },
  { type: 'driving_license', name: 'Valid Driving License (Class B/C/E)', authority: 'NTSA', required: true },
  { type: 'ntsa_badge', name: 'NTSA PSV Driver Badge', authority: 'NTSA', required: true },
  { type: 'good_conduct', name: 'Police Clearance (Good Conduct)', authority: 'DCI', required: true },
  { type: 'inspection_cert', name: 'Motor Vehicle Inspection Certificate', authority: 'NTSA', required: true },
  { type: 'psv_insurance', name: 'Commercial PSV Comprehensive Insurance', authority: 'Insurance Underwriter', required: true },
  { type: 'logbook', name: 'Logbook or Owner Lease Agreement', authority: 'NTSA / Owner', required: true },
];

export async function GET(req: NextRequest) {
  const auth = await requireSession();
  if ('res' in auth) return auth.res;

  try {
    const { searchParams } = new URL(req.url);
    const driverId = searchParams.get('driverId');

    if (!driverId) {
      return NextResponse.json({ error: 'driverId is required' }, { status: 400 });
    }

    // Drivers may read only their own documents; admins may read any.
    const isAdmin = auth.session.user.permissions.includes('admin:read:all');
    if (!isAdmin && auth.session.user.driverProfileId !== driverId) {
      return NextResponse.json({ error: 'You can only view your own documents' }, { status: 403 });
    }

    const docs: any[] = await db.$queryRawUnsafe(
      `SELECT * FROM "DriverDocument" WHERE "driverProfileId" = ? ORDER BY "createdAt" DESC`,
      driverId
    );

    const isFullyCompliant = REQUIRED_DRIVER_DOCS.every(reqDoc =>
      docs.some(d => d.type === reqDoc.type && d.status === 'verified')
    );

    return NextResponse.json({
      driverId,
      documents: docs,
      requiredChecklist: REQUIRED_DRIVER_DOCS,
      isFullyCompliant,
      storageConfigured: isStorageConfigured(),
    });
  } catch (err: any) {
    console.error('Fetch driver documents error:', err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

/**
 * PATCH /api/drivers/documents — update certificate metadata (number, expiry)
 * WITHOUT a file. The scan itself can only be attached through the multipart
 * upload endpoint; this endpoint rejects any client-supplied file URL so a
 * fabricated path can never stand in for a real, stored document.
 */
export async function PATCH(req: NextRequest) {
  const auth = await requireSession();
  if ('res' in auth) return auth.res;

  try {
    const body = await req.json();
    const { driverProfileId, type, documentNumber, expiryDate, fileUrl } = body;

    if (fileUrl !== undefined) {
      return NextResponse.json(
        { error: 'fileUrl is not accepted — upload the scan via /api/drivers/documents/upload' },
        { status: 400 },
      );
    }
    if (!driverProfileId || !type) {
      return NextResponse.json({ error: 'driverProfileId and type are required' }, { status: 400 });
    }

    // A driver may only update their own documents; admins may do it for them.
    const isAdmin = auth.session.user.permissions.includes('admin:read:all');
    if (!isAdmin && auth.session.user.driverProfileId !== driverProfileId) {
      return NextResponse.json({ error: 'You can only submit documents for yourself' }, { status: 403 });
    }

    const existing: any[] = await db.$queryRawUnsafe(
      `SELECT id FROM "DriverDocument" WHERE "driverProfileId" = ? AND "type" = ? LIMIT 1`,
      driverProfileId,
      type
    );

    const now = new Date().toISOString();
    const expiryIso = expiryDate ? new Date(expiryDate).toISOString() : null;

    if (existing.length > 0) {
      await db.$executeRawUnsafe(
        `UPDATE "DriverDocument" SET "documentNumber" = ?, "status" = 'pending', "expiryDate" = ?, "rejectionReason" = NULL, "verifiedAt" = NULL, "verifiedBy" = NULL, "updatedAt" = ? WHERE "id" = ?`,
        documentNumber || '',
        expiryIso,
        now,
        existing[0].id
      );
    } else {
      // Metadata-only first submission — the scan is still owed.
      const newId = `doc-${Date.now()}-${Math.random().toString(36).substring(2, 7)}`;
      await db.$executeRawUnsafe(
        `INSERT INTO "DriverDocument" ("id", "driverProfileId", "type", "documentNumber", "status", "expiryDate", "createdAt", "updatedAt") VALUES (?, ?, ?, ?, 'pending', ?, ?, ?)`,
        newId,
        driverProfileId,
        type,
        documentNumber || '',
        expiryIso,
        now,
        now
      );
    }

    // Update driver compliance status
    await db.$executeRawUnsafe(
      `UPDATE "DriverProfile" SET "complianceStatus" = 'pending_verification' WHERE "id" = ?`,
      driverProfileId
    );

    return NextResponse.json({ success: true });
  } catch (err: any) {
    console.error('Update driver document error:', err);
    return NextResponse.json({ error: err.message }, { status: 500 });
  }
}

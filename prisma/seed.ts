// Canonical database seed — the ONLY place reference fleet data is defined.
//
// Idempotent + converging: safe to re-run on any environment.
//  - Stages created earlier with different ids (stg-*) are converged to the
//    canonical catalog ids: the canonical row is created, vehicles/bookings/
//    trips are repointed, and the legacy row is deleted.
//  - Trains, users, driver profiles and vehicles are upserted by stable id so
//    logins (which resolve driver profiles by user phone/email) keep working.
//  - AppSettings gets the reference defaults ONLY if the row does not exist —
//    the admin pricing console owns that row afterwards.
//  - Vehicle runtime state (bookedSeats, status, charterLocked) and the fleet
//    base fare are never overwritten on update; use the admin console to
//    change pricing, re-seed only to repair structure.

import { PrismaClient } from '@prisma/client';
import { STAGES, TRAINS, DEFAULT_SETTINGS } from '../src/lib/feeder/reference';
import type { CabType } from '../src/lib/feeder/types';

const db = new PrismaClient();

type SeedVehicle = {
  id: string; // Vehicle id — stable, referenced by bookings and stream keys
  plate: string;
  type: CabType;
  stageId: string; // canonical stage id from the reference catalog
  trainId: string; // canonical train id from the reference catalog
};

type SeedDriver = {
  userId: string; // User row id — stable, login materializes against it
  profileId: string; // DriverProfile id — referenced by vehicles
  name: string;
  phone: string; // stored E.164 without '+' (platform convention)
  email: string;
  rating: number;
  vehicle: SeedVehicle;
};

/** Merge any duplicate user rows sharing this identity (phone/email are
 * unique columns, so dupes with different formats block upserts). Repoints
 * bookings and audit logs to the canonical row, merges profile duplicates,
 * then deletes the leftovers. */
async function mergeDuplicateUsers(canonicalUserId: string, phone: string, email: string) {
  const variants = await db.user.findMany({
    where: { OR: [{ phone }, { phone: `+${phone}` }, { email }] },
  });
  const dupes = variants.filter(v => v.id !== canonicalUserId);
  for (const dupe of dupes) {
    const dupeProfile = await db.driverProfile.findUnique({ where: { userId: dupe.id } });
    const canonicalProfile = await db.driverProfile.findUnique({ where: { userId: canonicalUserId } });

    // Bookings linked by userId (phone-linked bookings stay as-is).
    await db.booking.updateMany({ where: { userId: dupe.id }, data: { userId: canonicalUserId } });
    await db.auditLog.updateMany({ where: { actorId: dupe.id }, data: { actorId: canonicalUserId } });

    if (dupeProfile && canonicalProfile) {
      // Move runtime records onto the canonical profile, then delete the dupe
      // (FKs cascade-delete its documents and wallet entries).
      await db.vehicle.updateMany({ where: { driverProfileId: dupeProfile.id }, data: { driverProfileId: canonicalProfile.id } });
      await db.walletEntry.updateMany({ where: { driverProfileId: dupeProfile.id }, data: { driverProfileId: canonicalProfile.id } });
      await db.driverDocument.updateMany({ where: { driverProfileId: dupeProfile.id }, data: { driverProfileId: canonicalProfile.id } });
      await db.driverProfile.delete({ where: { id: dupeProfile.id } });
    } else if (dupeProfile && !canonicalProfile) {
      await db.driverProfile.delete({ where: { id: dupeProfile.id } }); // recreated below
    }

    // Keep the surviving row's data current, then remove the dupe.
    await db.user.update({
      where: { id: canonicalUserId },
      data: { phone, email },
    }).catch(() => undefined); // harmless if email/phone belongs to another survivor being processed later
    await db.user.delete({ where: { id: dupe.id } }).catch(() => undefined);
    console.log(`  merged duplicate user ${dupe.id} → ${canonicalUserId}`);
  }
}

// The platform's launch fleet — one vehicle per driver. Ids are stable so the
// seeder can be re-run without breaking foreign keys or live streams.
const DRIVERS: SeedDriver[] = [
  {
    userId: 'u-mwangi', profileId: 'dp-u-mwangi', name: 'Mwangi Kamau',
    phone: '254722334455', email: 'mwangi@msafiri.co.ke', rating: 4.9,
    vehicle: { id: 'veh-u-mwangi', plate: 'KDA 412M', type: '4-seater', stageId: 's-likoni-ferry', trainId: 't-dep-2' },
  },
  {
    userId: 'u-amani', profileId: 'dp-u-amani', name: 'Amani Bakari',
    phone: '254733445566', email: 'amani@msafiri.co.ke', rating: 4.8,
    vehicle: { id: 'veh-u-amani', plate: 'KDC 789C', type: '7-seater', stageId: 's-mtwapa', trainId: 't-dep-2' },
  },
  {
    userId: 'u-joseph', profileId: 'dp-u-joseph', name: 'Joseph Odhiambo',
    phone: '254744556677', email: 'joseph@msafiri.co.ke', rating: 4.7,
    vehicle: { id: 'veh-u-joseph', plate: 'KDB 234D', type: '11-seater', stageId: 's-kimbeni', trainId: 't-dep-2' },
  },
  {
    userId: 'u-halima', profileId: 'dp-u-halima', name: 'Halima Said',
    phone: '254755667788', email: 'halima@msafiri.co.ke', rating: 4.8,
    vehicle: { id: 'veh-u-halima', plate: 'KDD 567E', type: '14-seater', stageId: 's-naivas-diani', trainId: 't-dep-3' },
  },
  {
    userId: 'u-fatuma', profileId: 'dp-u-fatuma', name: 'Fatuma Ali',
    phone: '254766778899', email: 'fatuma@msafiri.co.ke', rating: 4.9,
    vehicle: { id: 'veh-u-fatuma', plate: 'KDA 123B', type: '4-seater', stageId: 's-kombani', trainId: 't-dep-3' },
  },
  {
    userId: 'u-patrick', profileId: 'dp-u-patrick', name: 'Patrick Mutua',
    phone: '254777889900', email: 'patrick@msafiri.co.ke', rating: 4.8,
    vehicle: { id: 'veh-u-patrick', plate: 'KDA 998P', type: '4-seater', stageId: 's-fayaz', trainId: 't-arr-2' },
  },
];

const capacityFor = (t: CabType): number => parseInt(t.split('-')[0]!, 10);

async function main() {
  console.log('Seeding canonical reference data…');

  // ── Stages: upsert canonical rows first (FK targets must exist), then
  // converge any legacy-id duplicates onto them ──
  for (const refStage of STAGES) {
    await db.stage.upsert({
      where: { id: refStage.id },
      create: { ...refStage, isActive: true },
      update: {
        name: refStage.name,
        area: refStage.area,
        coast: refStage.coast,
        travelMin: refStage.travelMin,
        peakAdjustMin: refStage.peakAdjustMin,
        landmark: refStage.landmark ?? null,
        lat: refStage.lat,
        lng: refStage.lng,
        isActive: true,
      },
    });

    const legacy = await db.stage.findFirst({
      where: { name: refStage.name, id: { not: refStage.id } },
    });
    if (legacy) {
      // Repoint everything referencing the legacy row, then remove it.
      await db.booking.updateMany({ where: { stageId: legacy.id }, data: { stageId: refStage.id } });
      await db.vehicle.updateMany({ where: { stageId: legacy.id }, data: { stageId: refStage.id } });
      await db.trip.updateMany({ where: { stageId: legacy.id }, data: { stageId: refStage.id } });
      await db.stage.delete({ where: { id: legacy.id } }).catch(() => undefined);
      console.log(`  converged stage ${legacy.id} → ${refStage.id}`);
    }
  }

  // ── Trains ──
  for (const refTrain of TRAINS) {
    await db.trainSchedule.upsert({
      where: { id: refTrain.id },
      create: { ...refTrain },
      update: {
        code: refTrain.code,
        time: refTrain.time,
        direction: refTrain.direction,
        origin: refTrain.origin,
        destination: refTrain.destination,
      },
    });
  }

  // ── Drivers: merge dupes, then user row, then profile, then vehicle ──
  for (const d of DRIVERS) {
    await mergeDuplicateUsers(d.userId, d.phone, d.email);

    await db.user.upsert({
      where: { id: d.userId },
      create: {
        id: d.userId,
        name: d.name,
        phone: d.phone,
        email: d.email,
        role: 'driver',
      },
      update: {
        name: d.name,
        phone: d.phone,
        email: d.email,
      },
    });

    const profile = await db.driverProfile.upsert({
      where: { id: d.profileId },
      create: {
        id: d.profileId,
        userId: d.userId,
        rating: d.rating,
        isVerified: true,
        complianceStatus: 'verified',
        isAvailable: true,
      },
      update: {
        userId: d.userId,
        rating: d.rating,
        isVerified: true,
        complianceStatus: 'verified',
      },
    });

    const capacity = capacityFor(d.vehicle.type);
    await db.vehicle.upsert({
      where: { id: d.vehicle.id },
      create: {
        id: d.vehicle.id,
        plateNumber: d.vehicle.plate,
        cabType: d.vehicle.type,
        capacity,
        stageId: d.vehicle.stageId,
        trainScheduleId: d.vehicle.trainId,
        driverProfileId: profile.id,
        baseFare: DEFAULT_SETTINGS.baseFareStage,
        currentFare: DEFAULT_SETTINGS.baseFareStage,
      },
      update: {
        plateNumber: d.vehicle.plate,
        cabType: d.vehicle.type,
        capacity,
        stageId: d.vehicle.stageId,
        trainScheduleId: d.vehicle.trainId,
        driverProfileId: profile.id,
        // NOTE: baseFare/currentFare deliberately NOT updated — pricing is
        // owned by the AppSettings row + the admin pricing console.
      },
    });

    // Keep the profile's current-vehicle pointer in sync.
    if (profile.currentVehicleId !== d.vehicle.id) {
      await db.driverProfile.update({
        where: { id: profile.id },
        data: { currentVehicleId: d.vehicle.id },
      });
    }
  }

  // ── Sweep: delete non-canonical stages left unreferenced by convergence ──
  const canonicalIds = STAGES.map(s => s.id);
  const orphans = await db.stage.findMany({
    where: { id: { notIn: canonicalIds }, vehicles: { none: {} }, pickupBookings: { none: {} }, trips: { none: {} } },
    select: { id: true },
  });
  for (const orphan of orphans) {
    await db.stage.delete({ where: { id: orphan.id } });
    console.log(`  removed orphan stage ${orphan.id}`);
  }

  // ── AppSettings: defaults only if absent (admin console owns it after) ──
  const existingSettings = await db.appSettings.findUnique({ where: { id: 'singleton' } });
  if (!existingSettings) {
    await db.appSettings.create({ data: { id: 'singleton', ...DEFAULT_SETTINGS } });
    console.log('  AppSettings created with reference defaults');
  }

  const counts = {
    stages: await db.stage.count(),
    trains: await db.trainSchedule.count(),
    vehicles: await db.vehicle.count(),
    driverProfiles: await db.driverProfile.count(),
  };
  console.log('Seeding complete:', JSON.stringify(counts));
}

main()
  .catch((e) => {
    console.error(e);
    process.exit(1);
  })
  .finally(() => db.$disconnect());

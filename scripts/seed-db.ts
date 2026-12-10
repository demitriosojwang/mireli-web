import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  console.log('🌱 Starting msafiri database seed...');

  // 1. Clear existing domain data (order matters for foreign keys)
  await prisma.transaction.deleteMany();
  await prisma.rating.deleteMany();
  await prisma.booking.deleteMany();
  await prisma.trip.deleteMany();
  await prisma.vehicle.deleteMany();
  await prisma.driverProfile.deleteMany();
  await prisma.sacco.deleteMany();
  await prisma.stage.deleteMany();
  await prisma.trainSchedule.deleteMany();
  await prisma.auditLog.deleteMany();
  await prisma.user.deleteMany();

  console.log('✓ Cleaned existing tables');

  // 2. Seed Saccos
  const likoniSacco = await prisma.sacco.create({
    data: {
      id: 'sacco-likoni',
      name: 'Likoni Matatu Sacco',
      registrationNo: 'NTSA/SACCO/2019/084',
      contactPhone: '+254711000111',
      commissionPct: 1.5,
    },
  });

  const coastSacco = await prisma.sacco.create({
    data: {
      id: 'sacco-coast',
      name: 'Coast Travelers Sacco',
      registrationNo: 'NTSA/SACCO/2018/142',
      contactPhone: '+254711000222',
      commissionPct: 1.5,
    },
  });

  const dianiSacco = await prisma.sacco.create({
    data: {
      id: 'sacco-diani',
      name: 'Diani Express Travelers',
      registrationNo: 'NTSA/SACCO/2021/309',
      contactPhone: '+254711000333',
      commissionPct: 2.0,
    },
  });

  console.log('✓ Seeded 3 transport Saccos');

  // 3. Seed Coastal Stages
  const stagesData = [
    // South Coast
    { id: 'stg-likoni', name: 'Likoni Ferry Container', area: 'Likoni', coast: 'south', travelMin: 45, peakAdjustMin: 25, landmark: 'Near ferry exit roundabout', lat: -4.0812, lng: 39.6648 },
    { id: 'stg-fayaz', name: 'Fayaz (Kona Mpya)', area: 'Likoni', coast: 'south', travelMin: 40, peakAdjustMin: 20, landmark: 'Kona Mpya junction', lat: -4.0950, lng: 39.6620 },
    { id: 'stg-shika', name: 'ShikaAdabu (Checkpoint)', area: 'Likoni', coast: 'south', travelMin: 35, peakAdjustMin: 15, landmark: 'Police checkpoint stage', lat: -4.1120, lng: 39.6580 },
    { id: 'stg-kombani', name: 'Kombani', area: 'Kombani', coast: 'south', travelMin: 55, peakAdjustMin: 20, landmark: 'Kombani market stage', lat: -4.1830, lng: 39.5250 },
    { id: 'stg-diani', name: 'Naivas Diani', area: 'Ukunda', coast: 'south', travelMin: 70, peakAdjustMin: 25, landmark: 'Naivas Supermarket parking bay', lat: -4.2780, lng: 39.5850 },
    // North Coast
    { id: 'stg-kimbeni', name: 'Kongowea / Kimbeni', area: 'Kongowea', coast: 'north', travelMin: 35, peakAdjustMin: 20, landmark: 'Near market entrance', lat: -4.0410, lng: 39.6780 },
    { id: 'stg-mtambo', name: 'Mtambo', area: 'Bamburi', coast: 'north', travelMin: 40, peakAdjustMin: 20, landmark: 'Mtambo stage', lat: -4.0280, lng: 39.6910 },
    { id: 'stg-bamburi', name: 'Bamburi', area: 'Bamburi', coast: 'north', travelMin: 45, peakAdjustMin: 25, landmark: 'Bamburi Total Energies station', lat: -4.0020, lng: 39.7120 },
    { id: 'stg-mtwapa', name: 'Mtwapa', area: 'Mtwapa', coast: 'north', travelMin: 55, peakAdjustMin: 30, landmark: 'Mtwapa Posta / Bridge', lat: -3.9430, lng: 39.7420 },
    { id: 'stg-malindi', name: 'Malindi', area: 'Malindi', coast: 'north', travelMin: 120, peakAdjustMin: 30, landmark: 'Malindi Complex Stage', lat: -3.2192, lng: 40.1169 },
  ];

  for (const stg of stagesData) {
    await prisma.stage.create({ data: stg });
  }
  console.log(`✓ Seeded ${stagesData.length} coastal stages`);

  // 4. Seed SGR Train Schedules (Real Timetable)
  const trainsData = [
    // Inbound (Departs Mombasa Terminus to Nairobi)
    { id: 't-dep-1', code: 'Inter-County (E1)', time: '08:00', direction: 'inbound', origin: 'Mombasa Terminus (MTM)', destination: 'Nairobi Terminus (NBO)' },
    { id: 't-dep-2', code: 'Madaraka Express (E2)', time: '15:00', direction: 'inbound', origin: 'Mombasa Terminus (MTM)', destination: 'Nairobi Terminus (NBO)' },
    { id: 't-dep-3', code: 'Night Train (N1)', time: '22:00', direction: 'inbound', origin: 'Mombasa Terminus (MTM)', destination: 'Nairobi Terminus (NBO)' },
    // Outbound (Arrives Mombasa Terminus from Nairobi)
    { id: 't-arr-1', code: 'Night Train (N2)', time: '03:55', direction: 'outbound', origin: 'Nairobi Terminus (NBO)', destination: 'Mombasa Terminus (MTM)' },
    { id: 't-arr-2', code: 'Inter-County (E3)', time: '14:00', direction: 'outbound', origin: 'Nairobi Terminus (NBO)', destination: 'Mombasa Terminus (MTM)' },
    { id: 't-arr-3', code: 'Madaraka Express (E4)', time: '20:30', direction: 'outbound', origin: 'Nairobi Terminus (NBO)', destination: 'Mombasa Terminus (MTM)' },
  ];

  for (const trn of trainsData) {
    await prisma.trainSchedule.create({ data: trn });
  }
  console.log(`✓ Seeded ${trainsData.length} SGR train schedules`);

  // 5. Seed Users (Admin, Drivers, Passengers)
  const adminUser = await prisma.user.create({
    data: {
      id: 'u-admin',
      email: 'admin@msafiri.co.ke',
      phone: '+254700000001',
      name: 'Msafiri Admin',
      role: 'admin',
    },
  });

  const driverUsers = [
    { id: 'u-mwangi', name: 'Mwangi Kamau', phone: '+254722334455', email: 'mwangi@msafiri.co.ke', saccoId: likoniSacco.id, plate: 'KDA 412M', type: '4-seater', cap: 4, stageId: 'stg-likoni', trainId: 't-dep-2' },
    { id: 'u-amani', name: 'Amani Bakari', phone: '+254733445566', email: 'amani@msafiri.co.ke', saccoId: coastSacco.id, plate: 'KDC 789C', type: '7-seater', cap: 7, stageId: 'stg-bamburi', trainId: 't-dep-2' },
    { id: 'u-joseph', name: 'Joseph Odhiambo', phone: '+254744556677', email: 'joseph@msafiri.co.ke', saccoId: coastSacco.id, plate: 'KDB 234D', type: '11-seater', cap: 11, stageId: 'stg-mtwapa', trainId: 't-dep-2' },
    { id: 'u-halima', name: 'Halima Said', phone: '+254755667788', email: 'halima@msafiri.co.ke', saccoId: likoniSacco.id, plate: 'KDD 567E', type: '14-seater', cap: 14, stageId: 'stg-diani', trainId: 't-dep-2' },
    { id: 'u-fatuma', name: 'Fatuma Ali', phone: '+254766778899', email: 'fatuma@msafiri.co.ke', saccoId: likoniSacco.id, plate: 'KDA 123B', type: '4-seater', cap: 4, stageId: 'stg-kombani', trainId: 't-dep-2' },
    { id: 'u-patrick', name: 'Patrick Mutua', phone: '+254777889900', email: 'patrick@msafiri.co.ke', saccoId: dianiSacco.id, plate: 'KDA 998P', type: '4-seater', cap: 4, stageId: 'stg-diani', trainId: 't-dep-3' },
  ];

  for (const d of driverUsers) {
    const user = await prisma.user.create({
      data: {
        id: d.id,
        name: d.name,
        phone: d.phone,
        email: d.email,
        role: 'driver',
      },
    });

    const driverProfile = await prisma.driverProfile.create({
      data: {
        id: `dp-${d.id}`,
        userId: user.id,
        saccoId: d.saccoId,
        ntsaBadge: `NTSA-PSV-${Math.floor(10000 + Math.random() * 90000)}`,
        rating: 4.8 + Math.random() * 0.2,
        totalTrips: Math.floor(20 + Math.random() * 50),
        isVerified: true,
      },
    });

    const vehicle = await prisma.vehicle.create({
      data: {
        id: `veh-${d.id}`,
        plateNumber: d.plate,
        cabType: d.type,
        capacity: d.cap,
        bookedSeats: 0,
        status: 'filling',
        baseFare: 450,
        currentFare: 450,
        stageId: d.stageId,
        trainScheduleId: d.trainId,
        driverProfileId: driverProfile.id,
        saccoId: d.saccoId,
        direction: 'inbound',
      },
    });

    await prisma.driverProfile.update({
      where: { id: driverProfile.id },
      data: { currentVehicleId: vehicle.id },
    });
  }

  console.log(`✓ Seeded ${driverUsers.length} verified drivers and fleet vehicles`);

  // 6. Log Initial Audit Entry
  await prisma.auditLog.create({
    data: {
      actorId: adminUser.id,
      actorName: adminUser.name,
      actorRole: adminUser.role,
      action: 'system.seed',
      entityType: 'database',
      metadata: JSON.stringify({ version: '1.0.0', stages: stagesData.length, trains: trainsData.length }),
    },
  });

  console.log('🚀 msafiri database seeded successfully!');
}

main()
  .catch((e) => {
    console.error('❌ Error during seed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });

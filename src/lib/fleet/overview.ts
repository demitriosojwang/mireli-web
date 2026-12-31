/**
 * Mireli Fleet — operator vehicle and driver overview.
 *
 * Fleet is not a passenger-bookable service: it is the operator view over the
 * drivers, vehicles, trips and earnings that already exist. Every number is
 * aggregated from those tables; nothing is estimated or invented.
 */
import { db } from "@/lib/db";

export type FleetVehicleRow = {
  driverId: string;
  name: string;
  plate: string;
  cabType: string;
  capacity: number;
  status: string;
  rideService: string;
  eligible: boolean;
  tripsCompleted: number;
  occupiedSeats: number;
  capacityRunMiles: number;
  grossMinor: number;
  netMinor: number;
  walletAvailableMinor: number;
};

export type FleetOverview = {
  generatedAt: string;
  totals: {
    drivers: number;
    active: number;
    trips: number;
    completedTrips: number;
    grossMinor: number;
    netMinor: number;
    availableMinor: number;
  };
  vehicles: FleetVehicleRow[];
};

/**
 * Build the fleet overview. `sinceDays` bounds the earnings window; trips are
 * counted from completed Trip rows, earnings from EarningsAllocation.
 */
export async function fleetOverview(sinceDays = 30): Promise<FleetOverview> {
  const since = new Date(Date.now() - Math.max(1, Math.min(sinceDays, 365)) * 24 * 60 * 60_000);

  const [drivers, wallets, trips, allocations] = await Promise.all([
    db.driver.findMany({
      orderBy: { createdAt: "asc" },
      select: {
        id: true, name: true, plate: true, cabType: true, capacity: true,
        status: true, rideService: true,
      },
    }),
    db.driverWallet.findMany({ select: { driverId: true, availableMinor: true } }),
    db.trip.findMany({
      where: { completedAt: { gte: since } },
      select: {
        driverId: true, capacity: true,
        bookings: { select: { seats: true, status: true } },
        reservedBookings: { select: { seats: true, status: true } },
      },
    }),
    db.earningsAllocation.findMany({
      where: { createdAt: { gte: since } },
      select: { driverId: true, fareMinor: true, surchargeMinor: true, netMinor: true },
    }),
  ]);

  const availableByDriver = new Map(wallets.map((w) => [w.driverId, w.availableMinor]));
  const completedByDriver = new Map<string, number>();
  const seatsByDriver = new Map<string, number>();
  const capacityByDriver = new Map<string, number>();
  const grossByDriver = new Map<string, number>();
  const netByDriver = new Map<string, number>();

  for (const trip of trips) {
    if (!trip.driverId) continue;
    completedByDriver.set(trip.driverId, (completedByDriver.get(trip.driverId) ?? 0) + 1);
    capacityByDriver.set(trip.driverId, (capacityByDriver.get(trip.driverId) ?? 0) + trip.capacity);
    const seated = [...trip.bookings, ...trip.reservedBookings]
      .filter((b) => ["confirmed", "boarded", "completed"].includes(b.status))
      .reduce((sum, b) => sum + b.seats, 0);
    seatsByDriver.set(trip.driverId, (seatsByDriver.get(trip.driverId) ?? 0) + seated);
  }
  for (const allocation of allocations) {
    grossByDriver.set(
      allocation.driverId,
      (grossByDriver.get(allocation.driverId) ?? 0) + allocation.fareMinor + allocation.surchargeMinor,
    );
    netByDriver.set(allocation.driverId, (netByDriver.get(allocation.driverId) ?? 0) + allocation.netMinor);
  }

  const vehicles: FleetVehicleRow[] = drivers.map((driver) => ({
    driverId: driver.id,
    name: driver.name,
    plate: driver.plate,
    cabType: driver.cabType,
    capacity: driver.capacity,
    status: driver.status,
    rideService: driver.rideService,
    eligible: driver.status === "active",
    tripsCompleted: completedByDriver.get(driver.id) ?? 0,
    occupiedSeats: seatsByDriver.get(driver.id) ?? 0,
    capacityRunMiles: capacityByDriver.get(driver.id) ?? 0,
    grossMinor: grossByDriver.get(driver.id) ?? 0,
    netMinor: netByDriver.get(driver.id) ?? 0,
    walletAvailableMinor: availableByDriver.get(driver.id) ?? 0,
  }));

  return {
    generatedAt: new Date().toISOString(),
    totals: {
      drivers: drivers.length,
      active: drivers.filter((d) => d.status === "active").length,
      trips: trips.length,
      completedTrips: trips.length,
      grossMinor: vehicles.reduce((sum, v) => sum + v.grossMinor, 0),
      netMinor: vehicles.reduce((sum, v) => sum + v.netMinor, 0),
      availableMinor: vehicles.reduce((sum, v) => sum + v.walletAvailableMinor, 0),
    },
    vehicles,
  };
}

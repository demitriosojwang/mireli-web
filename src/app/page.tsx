"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { motion, AnimatePresence, useAnimationControls } from "framer-motion";
import { DURATION, EASE_IN_OUT, EASE_OUT, KNOB_STRETCH, LAYOUT_ID, PRESS_SCALE, STAGGER_MS } from "@/lib/motion";
import { ACTIVE_BOOKING_STATUSES, INACTIVE_BOOKING_STATUSES } from "@/lib/state-machines";
import { SiteFooter, SiteHeader, SupportEmailLink } from "@/components/site-chrome";
import { AirportsFlow } from "@/components/app/airports-flow";
import { InstallPrompt } from "@/components/install-prompt";
import { BookingSheet, BookableTrip, BookingDraft } from "@/components/booking-sheet";
import { VehicleTypeIcon } from "@/components/vehicle-type-icon";
import { PaySheet } from "@/components/pay-sheet";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import {
  Command,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from "@/components/ui/command";
import { api, useMe } from "@/lib/client";
import { getApprovedCabReadinessLabel, getBookingCatalogueView, getCabAvailabilityCountLabel, hasPublishedCustomerPoints, shouldLoadTrainTimetable, type CatalogueStatus } from "@/lib/booking-catalogue";
import { fmtTime, ksh } from "@/lib/format";
import { calculateSharedFare, DEFAULT_BOOKING_FEE_AMOUNT } from "@/lib/pricing";
import { addNairobiDays, nairobiNowMinutes, nairobiWeekday } from "@/lib/nairobi-time";
import { calculateCharterFare, calculateStageCharterDriverFare } from "@/lib/charter-pricing";
import { calculateCharterVat, calculateIncludedVat } from "@/lib/charter-vat";
import { VEHICLE_CATEGORIES, VEHICLE_CATEGORY_LABELS, vehicleCategoryFromCabType, type VehicleCategory } from "@/lib/vehicle-types";
import { calculateVehicleBookingFee, getStageFareForVehicle, isPerRideVehicle } from "@/lib/vehicle-fares";
import { getBookingPaymentPreflight } from "@/lib/booking-payment-preflight";
import { MAX_STAGE_SEARCH_LENGTH, MIN_STAGE_SEARCH_LENGTH, isStageSearchReady } from "@/lib/stage-search";
import { PassengerPlaceLookup, type PassengerPlace } from "@/components/passenger/PassengerPlaceLookup";
import PickupMap, { type MapPoint, type RideMapSelection } from "@/components/passenger/PickupMap";
import { nearestConfiguredStage, type OffstageStage } from "@/lib/offstage-quote-core";
import {
  DatePicker,
  DotBadge,
  SeatMeter,
  SeatStepper,
  TrainPill,
  CharterBadge,
  fmtDateShort,
  todayStr,
} from "@/components/app/shared";
import {
  Anchor,
  CalendarDays,
  Check,
  ChevronsUpDown,
  Clock,
  Crown,
  Home as HomeIcon,
  Loader2,
  MapPin,
  Navigation,
  Ticket as TicketIcon,
  Train as TrainIcon,
  TrainFront,
  Plane,
  Users,
  Zap,
} from "lucide-react";
import { cn } from "@/lib/utils";

interface RouteInfo {
  id: string;
  name: string;
  charterPrice: number;
}

interface StagePoint {
  id: string;
  name: string;
  order: number;
  fare: number;
  homeSurcharge: number;
}

interface PointSearchResult extends StagePoint {
  routeId: string;
  route: RouteInfo;
}

interface SelectedPoint {
  point: StagePoint;
  route: RouteInfo;
  coast: "north" | "south";
}

interface BookingRow {
  id: string;
  code: string;
  stageName: string | null;
  status: string;
  cashDue: number;
  isCharter: boolean;
  departureAt: string | null;
  driver: { name: string; plate: string; phone?: string | null } | null;
}

interface DriverVehicleType {
  cabType: string;
  count: number;
  capacities: number[];
}

interface VehicleOption {
  id: string;
  cabType: string;
  capacity: number | null;
  category: VehicleCategory;
}

function normalizeCabType(cabType: string): string {
  return cabType.trim().toLowerCase().replace(/\s+/g, " ");
}

function vehicleOptionId(cabType: string, capacity: number | null): string {
  return `${normalizeCabType(cabType)}|${capacity ?? "unknown"}`;
}

interface TrainRow {
  id: string;
  name: string;
  direction: "MBA_TO_NBO" | "NBO_TO_MBA";
  originTime: string;
  destTime: string;
  destDayOffset: number;
  serviceDays: number[];
}

const CATALOGUE_TIMEOUT_MS = 8_000;
const STAGE_SEARCH_TIMEOUT_MS = 8_000;
const TRIP_AVAILABILITY_TIMEOUT_MS = 12_000;

function coastOf(routeName: string): "north" | "south" {
  return routeName.toLowerCase().includes("south") ? "south" : "north";
}

export default function Home() {
  const { me } = useMe();
  const router = useRouter();
  const searchParams = useSearchParams();
  const destinationType = searchParams.get("type") === "airport" ? "airport" : "sgr";
  const [direction, setDirection] = useState<"FROM_TERMINUS" | "TO_TERMINUS">("FROM_TERMINUS");
  const [scheduledDate, setDate] = useState(() => todayStr());
  // Pickup mode: "now" pins the date to today and auto-picks the next train
  // still catchable today; "later" is the classic schedule flow. Uber-style.
  const [pickupMode, setPickupMode] = useState<"now" | "later">("later");
  const [pointCount, setPointCount] = useState(0);
  const [offstageQuoteRouteIds, setOffstageQuoteRouteIds] = useState<string[]>([]);
  const [bookingFeeAmount, setBookingFeeAmount] = useState(DEFAULT_BOOKING_FEE_AMOUNT);
  const [routesStatus, setRoutesStatus] = useState<CatalogueStatus>("loading");
  const [trips, setTrips] = useState<BookableTrip[] | null>(null);
  const [tripsStatus, setTripsStatus] = useState<CatalogueStatus>("loading");
  // Driver eligibility is platform-wide, not tied to the selected direction
  // or stop. Keep the last known result while the passenger changes filters;
  // availability refreshes it when the selected route is queried.
  const [hasEligibleDrivers, setHasEligibleDrivers] = useState<boolean | null>(null);
  const [eligibleDriverCount, setEligibleDriverCount] = useState<number | null>(null);
  const [driverVehicleTypes, setDriverVehicleTypes] = useState<DriverVehicleType[]>([]);
  const [mapStops, setMapStops] = useState<(MapPoint & PointSearchResult)[]>([]);
  const [airportMap, setAirportMap] = useState<RideMapSelection | null>(null);
  const [timetable, setTimetable] = useState<TrainRow[]>([]);
  const [timetableStatus, setTimetableStatus] = useState<CatalogueStatus>("loading");
  const [catalogueRetry, setCatalogueRetry] = useState(0);
  const [myBookings, setMyBookings] = useState<BookingRow[]>([]);
  const [myBookingsLoadError, setMyBookingsLoadError] = useState(false);
  const [isRefreshing, setLoading] = useState(false);
  const [loadedQuery, setLoadedQuery] = useState<string | null>(null);
  const [tripRefreshKey, setTripRefreshKey] = useState(0);
  const [pointPickerOpen, setPointPickerOpen] = useState(false);
  const pointPickerTrigger = useRef<HTMLButtonElement>(null);
  const [pointSearch, setPointSearch] = useState("");
  const [pointMatches, setPointMatches] = useState<PointSearchResult[]>([]);
  const [pointSearchStatus, setPointSearchStatus] = useState<CatalogueStatus | "idle">("idle");
  const [pointSearchHasMore, setPointSearchHasMore] = useState(false);
  const [pointSearchRetry, setPointSearchRetry] = useState(0);
  const [journeyCollapsed, setJourneyCollapsed] = useState(false);
  // selection state (original store equivalents)
  const [scheduledTrainKey, setTrainKey] = useState<string | null>(null);
  const [selectedPoint, setSelectedPoint] = useState<SelectedPoint | null>(null);
  const [homePickup, setHomePickup] = useState(false);
  const [sgrAddress, setSgrAddress] = useState<PassengerPlace | null>(null);
  const [sgrAddressText, setSgrAddressText] = useState("");
  const [sgrPinPicking, setSgrPinPicking] = useState(false);
  const [charter, setCharter] = useState(false);
  const [vehicleChoice, setVehicleChoice] = useState<{ key: string; optionId: string; category: VehicleCategory } | null>(null);
  const [requestedSeats, setSeats] = useState(1);
  const bookingCatalogueView = getBookingCatalogueView(routesStatus, pointCount);
  const today = todayStr();
  const date = pickupMode === "now" ? today : scheduledDate;
  const nextTrainKey = useMemo(() => {
    if (pickupMode !== "now") return null;
    const fromTerminus = direction === "FROM_TERMINUS";
    const wantDirection = fromTerminus ? "NBO_TO_MBA" : "MBA_TO_NBO";
    const earliestMinute = nairobiNowMinutes() + (fromTerminus ? 0 : 30);
    return timetable
      .filter((train) => train.direction === wantDirection && train.serviceDays.includes(
        nairobiWeekday(addNairobiDays(today, fromTerminus ? -train.destDayOffset : 0)),
      ))
      .map((train) => {
        const [hours, minutes] = (fromTerminus ? train.destTime : train.originTime).split(":").map(Number);
        return { id: train.id, minute: hours * 60 + minutes };
      })
      .filter(({ minute }) => minute >= earliestMinute)
      .sort((first, second) => first.minute - second.minute)[0]?.id ?? null;
  }, [pickupMode, direction, today, timetable]);
  const trainKey = pickupMode === "now" ? nextTrainKey : scheduledTrainKey;

  // Load the chosen train's departures once so we can show other served routes
  // if the selected stop has no cab. Checkout still requires a matching route.
  const queryKey = selectedPoint && trainKey
    ? `${direction}|${date}|${trainKey}`
    : null;
  const vehicleSelectionKey = selectedPoint && queryKey ? `${queryKey}|${selectedPoint.route.id}` : null;
  const selectedVehicleCategory = vehicleChoice?.key === vehicleSelectionKey ? vehicleChoice.category : null;
  const selectedVehicleOptionId = vehicleChoice?.key === vehicleSelectionKey ? vehicleChoice.optionId : null;
  const loading = Boolean(queryKey) && (isRefreshing || loadedQuery !== queryKey);

  const [draft, setDraft] = useState<BookingDraft | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [payFor, setPayFor] = useState<BookingRow | null>(null);
  const [checkingPayment, setCheckingPayment] = useState(false);
  const [bookingStartError, setBookingStartError] = useState<string | null>(null);

  const isAuthed = !!me?.session;

  const refreshTrips = useCallback(() => {
    setLoading(true);
    setTripRefreshKey((key) => key + 1);
  }, []);

  const retryCatalogues = useCallback(() => {
    setRoutesStatus("loading");
    setTimetableStatus("loading");
    setCatalogueRetry((attempt) => attempt + 1);
  }, []);

  const changeDirection = useCallback((nextDirection: "FROM_TERMINUS" | "TO_TERMINUS") => {
    if (nextDirection === direction) return;
    setDirection(nextDirection);
    setTrainKey(null);
    setSelectedPoint(null);
    setHomePickup(false);
    setSgrAddress(null);
    setSgrAddressText("");
    setSgrPinPicking(false);
    setJourneyCollapsed(false);
    setPointPickerOpen(false);
    setPointSearch("");
    setPointMatches([]);
    setPointSearchStatus("idle");
    setPointSearchHasMore(false);
    setTrips(null);
    setLoadedQuery(null);
    setTripsStatus("loading");
    setBookingStartError(null);
  }, [direction]);

  const loadMyBookings = useCallback(async () => {
    try {
      const res = await api<{ bookings: BookingRow[] }>("/api/bookings");
      setMyBookings(res.bookings.filter((b) => ACTIVE_BOOKING_STATUSES.includes(b.status)));
      setMyBookingsLoadError(false);
    } catch {
      setMyBookingsLoadError(true);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    api<{ pointCount: number; offstageQuoteRouteIds?: string[] }>("/api/routes", {
      signal: controller.signal,
      timeoutMs: CATALOGUE_TIMEOUT_MS,
    })
      .then((response) => {
        setOffstageQuoteRouteIds(response.offstageQuoteRouteIds ?? []);
        const nextPointCount = hasPublishedCustomerPoints(response.pointCount) ? response.pointCount : 0;
        setPointCount(nextPointCount);
        setRoutesStatus(nextPointCount ? "ready" : "empty");
        if (!nextPointCount) {
          setSelectedPoint(null);
          setHomePickup(false);
          setJourneyCollapsed(false);
          setTrips(null);
          setLoadedQuery(null);
        }
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setOffstageQuoteRouteIds([]);
        setPointCount(0);
        setRoutesStatus("error");
      });
    api<{ bookingFeeAmount: number }>("/api/booking-fee", {
      signal: controller.signal,
      timeoutMs: CATALOGUE_TIMEOUT_MS,
    })
      .then((response) => setBookingFeeAmount(response.bookingFeeAmount))
      .catch(() => {
        if (!controller.signal.aborted) setBookingFeeAmount(DEFAULT_BOOKING_FEE_AMOUNT);
      });
    api<{ hasEligibleDrivers: boolean; eligibleDriverCount: number; cabTypes?: DriverVehicleType[] }>("/api/driver-supply", {
      signal: controller.signal,
      timeoutMs: CATALOGUE_TIMEOUT_MS,
    })
      .then((response) => {
        setHasEligibleDrivers(response.hasEligibleDrivers);
        setEligibleDriverCount(response.eligibleDriverCount);
        setDriverVehicleTypes(response.cabTypes ?? []);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setHasEligibleDrivers(null);
          setEligibleDriverCount(null);
          setDriverVehicleTypes([]);
        }
      });
    api<{ stops: (MapPoint & PointSearchResult)[] }>("/api/route-map", {
      signal: controller.signal,
      timeoutMs: CATALOGUE_TIMEOUT_MS,
    })
      .then((response) => setMapStops(response.stops ?? []))
      .catch(() => {
        if (!controller.signal.aborted) setMapStops([]);
      });
    return () => controller.abort();
  }, [catalogueRetry]);

  useEffect(() => {
    if (!shouldLoadTrainTimetable(routesStatus)) return;

    const controller = new AbortController();
    api<{ trains: TrainRow[] }>("/api/trains", {
      signal: controller.signal,
      timeoutMs: CATALOGUE_TIMEOUT_MS,
    })
      .then((response) => {
        if (controller.signal.aborted) return;
        setTimetable(response.trains);
        setTimetableStatus(response.trains.length ? "ready" : "empty");
      })
      .catch(() => {
        if (controller.signal.aborted) return;
        setTimetable([]);
        setTimetableStatus("error");
      });
    return () => controller.abort();
  }, [routesStatus]);

  useEffect(() => {
    const query = pointSearch.trim();
    // The public search endpoint deliberately requires at least two
    // characters and caps its response. Never request the full catalogue when
    // the picker opens with an empty query. An empty query inside an open
    // picker asks the endpoint for its bounded suggested-stops slice instead.
    if (routesStatus === "ready" && pointCount === 0) return;
    if (!pointPickerOpen) return;
    // One typed character is below the search minimum but not empty: keep the
    // suggestions on screen instead of firing a request that returns nothing.
    if (query.length === 1) return;

    const controller = new AbortController();
    let active = true;
    const timeout = window.setTimeout(() => {
      setPointSearchStatus("loading");
      api<{ points: PointSearchResult[]; hasMore: boolean }>(
        `/api/stages?q=${encodeURIComponent(query)}`,
        { signal: controller.signal, timeoutMs: STAGE_SEARCH_TIMEOUT_MS },
      )
        .then((response) => {
          if (!active) return;
          setPointMatches(response.points);
          setPointSearchHasMore(response.hasMore);
          setPointSearchStatus(response.points.length ? "ready" : "empty");
        })
        .catch(() => {
          if (!active || controller.signal.aborted) return;
          setPointMatches([]);
          setPointSearchHasMore(false);
          setPointSearchStatus("error");
        });
    }, query.length >= 2 ? 250 : 0);

    return () => {
      active = false;
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [pointPickerOpen, pointSearch, pointSearchRetry, routesStatus, pointCount]);

  useEffect(() => {
    if (!isAuthed) return;
    let active = true;
    api<{ bookings: BookingRow[] }>("/api/bookings")
      .then((res) => {
        if (!active) return;
        setMyBookings(res.bookings.filter((b) => ACTIVE_BOOKING_STATUSES.includes(b.status)));
        setMyBookingsLoadError(false);
      })
      .catch(() => { if (active) setMyBookingsLoadError(true); });
    return () => { active = false; };
  }, [isAuthed]);

  useEffect(() => {
    if (destinationType !== "sgr" || !trainKey || !queryKey) return;
    const requestedQueryKey = queryKey;
    const controller = new AbortController();
    let active = true;
    api<{ trips: BookableTrip[]; hasEligibleDrivers: boolean }>(
      `/api/trips?date=${date}&direction=${direction}&trainId=${encodeURIComponent(trainKey)}`,
      { signal: controller.signal, timeoutMs: TRIP_AVAILABILITY_TIMEOUT_MS },
    )
      .then((res) => {
        if (!active) return;
        setTrips(res.trips);
        setHasEligibleDrivers(res.hasEligibleDrivers);
        setTripsStatus(res.trips.length ? "ready" : "empty");
      })
      .catch(() => {
        if (!active || controller.signal.aborted) return;
        setTrips([]);
        setTripsStatus("error");
      })
      .finally(() => {
        if (!active) return;
        setLoading(false);
        setLoadedQuery(requestedQueryKey);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [destinationType, direction, date, trainKey, queryKey, tripRefreshKey]);

  const charterDestinationStage = useMemo(() => {
    if (!selectedPoint || !sgrAddress) return null;
    const routeStages: OffstageStage[] = mapStops
      .filter((stop) => stop.routeId === selectedPoint.route.id)
      .map(({ id, routeId, name, order, lat, lng, fare, homeSurcharge }) => ({
        id, routeId, name, order, lat, lng, fare, homeSurcharge,
      }));
    return nearestConfiguredStage(routeStages, {
      latitude: sgrAddress.lat,
      longitude: sgrAddress.lng,
    });
  }, [mapStops, selectedPoint, sgrAddress]);

  const pricingPoint = homePickup && charter && sgrAddress
    ? charterDestinationStage
    : selectedPoint?.point ?? null;

  async function openBooking(trip: BookableTrip) {
    if (!selectedPoint || !selectedVehicleCategory || !selectedVehicleOptionId ||
        vehicleCategoryFromCabType(trip.vehicle?.cabType) !== selectedVehicleCategory ||
        vehicleOptionId(trip.vehicle?.cabType ?? "", trip.capacity) !== selectedVehicleOptionId ||
        !trainKey || trip.train?.id !== trainKey || selectedPoint.route.id !== trip.routeId || checkingPayment) return;
    if (homePickup && charter && !sgrAddress) {
      setBookingStartError("Search for or pin your charter destination first.");
      return;
    }
    if (homePickup && charter && !charterDestinationStage) {
      setBookingStartError("The destination could not be matched to a configured SGR fare. Choose a different pin or approved stage.");
      return;
    }
    const farePoint = homePickup && charter ? charterDestinationStage : selectedPoint.point;
    if (!farePoint) return;
    const stageFare = getStageFareForVehicle({
      stageName: farePoint.name,
      cabType: trip.vehicle?.cabType,
      capacity: trip.capacity,
      fallbackFare: farePoint.fare,
    });
    if (stageFare === null) {
      setBookingStartError("Pricing for this vehicle type is not configured at this stop yet.");
      return;
    }
    setBookingStartError(null);
    setCheckingPayment(true);
    try {
      let stkAvailable = false;
      try {
        const options = await api<{ methods?: string[] }>("/api/pay/options", {
          timeoutMs: CATALOGUE_TIMEOUT_MS,
        });
        stkAvailable = Array.isArray(options.methods) && options.methods.includes("mpesa_stk");
      } catch {
        // Payment discovery must never stop a passenger from booking; the pay
        // sheet reports checkout availability after the seat is held.
        stkAvailable = false;
      }

      const configuredFee = trip.platformFeeAmount ?? bookingFeeAmount;
      const feeAmount = charter && !homePickup
        ? configuredFee * trip.capacity
        : calculateVehicleBookingFee({
          cabType: trip.vehicle?.cabType,
          configuredPerSeatFee: configuredFee,
          seats,
          charter,
        });
      const charterFare = charter
        ? homePickup
          ? calculateCharterFare(trip.capacity, stageFare)
          : calculateStageCharterDriverFare(trip.capacity, stageFare)
        : 0;
      const charterVat = charter
        ? homePickup ? calculateCharterVat(charterFare) : calculateIncludedVat(charterFare)
        : 0;
      const total =
        (charter
          ? charterFare + (homePickup ? charterVat : feeAmount)
          : calculateSharedFare(stageFare, trip.capacity, seats)) +
        (homePickup && !charter
          ? selectedPoint.point.homeSurcharge * seats
          : 0) +
        (charter ? 0 : feeAmount);
      const creditBalanceValue = me?.creditBalance ?? 0;
      const creditBalance = Number.isSafeInteger(creditBalanceValue) ? creditBalanceValue : 0;
      const preflight = getBookingPaymentPreflight(total, creditBalance, stkAvailable);

      if (!preflight.canProceed) {
        setBookingStartError("We couldn’t prepare this booking. Please try again.");
        return;
      }

      setDraft({
        trip: { ...trip, stages: [{ ...farePoint, fare: stageFare }] },
        stageId: farePoint.id,
        travelDate: date,
        seats,
        charter,
        vehicleCategory: selectedVehicleCategory,
        homePickup,
        homeAddress: homePickup && charter ? sgrAddress?.address ?? "" : "",
        homeLocation: homePickup && charter ? sgrAddress : null,
        useCredit: preflight.useCredit,
      });
      setSheetOpen(true);
    } finally {
      setCheckingPayment(false);
    }
  }

  /* ─── Derived data (all hooks run before any early return) ──────────────── */

  // Show only trains operating on the selected Kenya service date. A train
  // arriving at MTM after midnight belongs to its previous origin date.
  const trainOptions = useMemo(() => {
    const wantDir = direction === "FROM_TERMINUS" ? "NBO_TO_MBA" : "MBA_TO_NBO";
    return timetable
      .filter((t) => {
        if (t.direction !== wantDir) return false;
        const serviceDate = direction === "FROM_TERMINUS" ? addNairobiDays(date, -t.destDayOffset) : date;
        return t.serviceDays.includes(nairobiWeekday(serviceDate));
      })
      .map((t) => {
        const mtmTime = t.direction === "MBA_TO_NBO" ? t.originTime : t.destTime;
        const key = t.id;
        return {
          id: t.id,
          key,
          time: mtmTime,
          name: t.name,
          label: direction === "FROM_TERMINUS" ? "Arrives MTM" : "Departs MTM",
        };
      })
      .sort((a, b) => a.time.localeCompare(b.time));
  }, [timetable, direction, date]);

  const selectedTrain = trainKey ? trainOptions.find((option) => option.key === trainKey) ?? null : null;
  const journeyStepDone = Boolean(selectedPoint && journeyCollapsed);

  const pointLabelCap = direction === "FROM_TERMINUS" ? "Drop-off" : "Pickup";

  // The search response is already bounded; group only the small matching set.
  const pointGroups = useMemo(() => {
    const groups = new Map<string, { route: RouteInfo; coast: "north" | "south"; points: PointSearchResult[] }>();
    for (const point of pointMatches) {
      const route = point.route;
      const group = groups.get(route.id);
      if (group) {
        group.points.push(point);
      } else {
        groups.set(route.id, { route, coast: coastOf(route.name), points: [point] });
      }
    }
    return Array.from(groups.values());
  }, [pointMatches]);

  // Keep route supply separate from bookability so a vehicle type does not
  // disappear just because its trips are full or unavailable for charter.
  const bookableTrips = useMemo(() => (trips ?? []).filter((trip) =>
    trip.train?.id === trainKey && trip.bookable &&
    (charter ? trip.seatsLeft === trip.capacity : trip.seatsLeft > 0),
  ), [trips, trainKey, charter]);
  const routeTrips = useMemo(() => queryKey && loadedQuery === queryKey
    ? (trips ?? []).filter((trip) => trip.train?.id === trainKey && trip.routeId === selectedPoint?.route.id)
    : [], [trips, trainKey, loadedQuery, queryKey, selectedPoint]);
  const routeBookableTrips = useMemo(() => routeTrips.filter((trip) =>
    trip.bookable && (charter ? trip.seatsLeft === trip.capacity : trip.seatsLeft > 0),
  ), [routeTrips, charter]);
  const vehicleOptions = useMemo(() => {
    const options = new Map<string, VehicleOption>();
    const addOption = (cabType: string, capacity: number | null) => {
      const cleanType = cabType.trim();
      if (!cleanType) return;
      const id = vehicleOptionId(cleanType, capacity);
      options.set(id, {
        id,
        cabType: cleanType,
        capacity,
        category: vehicleCategoryFromCabType(cleanType),
      });
    };

    for (const vehicle of driverVehicleTypes) {
      for (const capacity of vehicle.capacities) addOption(vehicle.cabType, capacity);
    }
    for (const trip of routeTrips) {
      if (trip.vehicle?.cabType) addOption(trip.vehicle.cabType, trip.capacity);
    }

    const representedCategories = new Set(Array.from(options.values(), (option) => option.category));
    for (const category of VEHICLE_CATEGORIES) {
      if (!representedCategories.has(category)) addOption(VEHICLE_CATEGORY_LABELS[category], null);
    }

    const categoryOrder = new Map(VEHICLE_CATEGORIES.map((category, index) => [category, index]));
    return Array.from(options.values()).sort((first, second) =>
      (categoryOrder.get(first.category) ?? 0) - (categoryOrder.get(second.category) ?? 0) ||
      first.cabType.localeCompare(second.cabType) ||
      (first.capacity ?? 0) - (second.capacity ?? 0),
    );
  }, [driverVehicleTypes, routeTrips]);
  const vehicleChoices = useMemo(() => {
    return vehicleOptions.map((option) => {
      const { id, cabType, capacity, category } = option;
      const matching = capacity === null ? [] : routeTrips.filter((trip) =>
        vehicleOptionId(trip.vehicle?.cabType ?? "", trip.capacity) === id,
      );
      const bookable = capacity === null ? [] : routeBookableTrips.filter((trip) =>
        vehicleOptionId(trip.vehicle?.cabType ?? "", trip.capacity) === id,
      );
      const stageFare = capacity !== null && pricingPoint ? getStageFareForVehicle({
        stageName: pricingPoint.name,
        cabType,
        capacity,
        fallbackFare: pricingPoint.fare,
      }) : null;
      const quoteCharter = charter && !isPerRideVehicle(category) && capacity !== null;
      const stageCharter = quoteCharter && !homePickup;
      const driverFare = stageFare === null || capacity === null
        ? null
        : quoteCharter
          ? homePickup
            ? calculateCharterFare(capacity, stageFare)
            : calculateStageCharterDriverFare(capacity, stageFare)
          : stageFare;
      const vat = driverFare === null || !quoteCharter
        ? 0
        : homePickup ? calculateCharterVat(driverFare) : calculateIncludedVat(driverFare);
      const configuredFee = matching[0]?.platformFeeAmount ?? bookingFeeAmount;
      const platformFee = stageCharter && capacity !== null
        ? configuredFee * capacity
        : calculateVehicleBookingFee({
          cabType,
          configuredPerSeatFee: configuredFee,
          seats: 1,
          charter: quoteCharter,
        });
      const total = driverFare === null
        ? null
        : driverFare + (quoteCharter ? homePickup ? vat : platformFee : platformFee);
      const quoteDetails = total === null ? [] : [{
        key: `${id}|${stageFare}|${platformFee}`,
        cabType,
        capacity,
        driverFare: driverFare as number,
        platformFee,
        vat,
        total,
        quoteCharter,
        stageCharter,
        perRide: isPerRideVehicle(category),
      }];
      const unpricedCount = capacity !== null && pricingPoint && stageFare === null ? 1 : 0;
      const pricedBookableCount = bookable.filter((trip) => pricingPoint && getStageFareForVehicle({
        stageName: pricingPoint.name,
        cabType: trip.vehicle?.cabType,
        capacity: trip.capacity,
        fallbackFare: pricingPoint.fare,
      }) !== null).length;

      return {
        id,
        cabType,
        category,
        supplyCount: matching.length,
        bookableCount: pricedBookableCount,
        capacity,
        quoteDetails,
        unpricedCount,
      };
    });
  }, [routeTrips, routeBookableTrips, vehicleOptions, selectedPoint, pricingPoint, bookingFeeAmount, charter, homePickup]);
  const visibleTrips = useMemo(() => selectedVehicleCategory && selectedVehicleOptionId && selectedPoint && pricingPoint
    ? routeBookableTrips.filter((trip) => vehicleCategoryFromCabType(trip.vehicle?.cabType) === selectedVehicleCategory &&
        vehicleOptionId(trip.vehicle?.cabType ?? "", trip.capacity) === selectedVehicleOptionId &&
        getStageFareForVehicle({
          stageName: pricingPoint.name,
          cabType: trip.vehicle?.cabType,
          capacity: trip.capacity,
          fallbackFare: pricingPoint.fare,
        }) !== null)
    : [], [routeBookableTrips, selectedVehicleCategory, selectedVehicleOptionId, selectedPoint, pricingPoint]);
  const alternativeRoutes = Array.from(new Map(bookableTrips
    .filter(trip => trip.routeId !== selectedPoint?.route.id)
    .map(trip => [trip.routeId, trip.routeName])).entries());

  // How many seats can actually be booked on the cabs currently listed?
  const seatCap = useMemo(() => {
    if (selectedVehicleCategory && isPerRideVehicle(selectedVehicleCategory)) return 1;
    if (loading) return 1;
    if (!visibleTrips.length) return 1;
    const maxLeft = Math.max(...visibleTrips.map((t) => Math.max(t.seatsLeft, 0)));
    return Math.max(1, Math.min(6, maxLeft));
  }, [loading, selectedVehicleCategory, visibleTrips]);

  const seats = Math.min(requestedSeats, seatCap);

  // Live fare preview
  const previewStage = pricingPoint;
  const farePreview = (() => {
    const pricedTrips = previewStage && selectedPoint
      ? visibleTrips.flatMap((trip) => {
          const stageFare = getStageFareForVehicle({
            stageName: previewStage.name,
            cabType: trip.vehicle?.cabType,
            capacity: trip.capacity,
            fallbackFare: previewStage.fare,
          });
          if (stageFare === null) return [];
          const baseFare = charter
            ? homePickup
              ? calculateCharterFare(trip.capacity, stageFare)
              : calculateStageCharterDriverFare(trip.capacity, stageFare)
            : calculateSharedFare(stageFare, trip.capacity, seats);
          const vat = charter
            ? homePickup ? calculateCharterVat(baseFare) : calculateIncludedVat(baseFare)
            : 0;
          const configuredFee = trip.platformFeeAmount ?? bookingFeeAmount;
          const platformFee = charter && !homePickup
            ? configuredFee * trip.capacity
            : calculateVehicleBookingFee({
              cabType: trip.vehicle?.cabType,
              configuredPerSeatFee: configuredFee,
              seats,
              charter,
            });
          const total = baseFare + (charter ? homePickup ? vat : platformFee : platformFee);
          return [{ baseFare, vat, platformFee, total }];
        })
      : [];
    const charterFares = charter ? pricedTrips.map((trip) => trip.baseFare + trip.vat) : [];
    const sharedFares = !charter ? pricedTrips.map((trip) => trip.baseFare + trip.platformFee) : [];
    const base = pricedTrips.length ? Math.min(...pricedTrips.map((trip) => trip.baseFare + trip.vat)) : 0;
    const surcharge = 0;
    const platformFee = pricedTrips.length ? Math.min(...pricedTrips.map((trip) => trip.platformFee)) : 0;
    return {
      base,
      surcharge,
      platformFee,
      hasCharterCab: charterFares.length > 0,
      hasVariableSharedFare: new Set(sharedFares).size > 1,
      total: pricedTrips.length
        ? Math.min(...pricedTrips.map((trip) => trip.total)) + surcharge
        : 0,
    };
  })();

  function selectSgrStop(point: PointSearchResult) {
    setBookingStartError(null);
    setSgrAddress(null);
    setSgrAddressText("");
    setSgrPinPicking(false);
    setHomePickup(false);
    setSelectedPoint({ point, route: point.route, coast: coastOf(point.route.name) });
    setJourneyCollapsed(Boolean(trainKey));
    setPointPickerOpen(false);
  }

  function selectSgrAddress(place: PassengerPlace) {
    setSgrAddress(place);
    setSgrAddressText(place.address);
    setSgrPinPicking(false);
    setBookingStartError(null);
  }

  function pinSgrAddress(location: { lat: number; lng: number }) {
    const lat = Number(location.lat.toFixed(6));
    const lng = Number(location.lng.toFixed(6));
    const place: PassengerPlace = {
      id: "private-address",
      name: "Pinned destination",
      address: `Pinned destination (${lat.toFixed(5)}, ${lng.toFixed(5)})`,
      lat,
      lng,
    };
    selectSgrAddress(place);
  }

  const airportMode = destinationType === "airport";
  const visibleAirportMap = airportMode ? airportMap : null;
  const sgrPrivatePin = homePickup ? sgrAddress : null;
  const selectedSgrPin = sgrPrivatePin ?? mapStops.find((stop) => stop.id === selectedPoint?.point.id);
  const sgrMapPins = useMemo(() => sgrPrivatePin ? [...mapStops, sgrPrivatePin] : mapStops, [mapStops, sgrPrivatePin]);

  return (
    <div className="flex min-h-dvh flex-col bg-background">
      <SiteHeader />

      <div className="mx-auto w-full max-w-md space-y-3 px-4 pt-3 sm:max-w-2xl sm:px-6 lg:max-w-5xl">
        <nav aria-label="Ride services" className="flex gap-6 border-b sm:gap-10">
          <Link
            href="/"
            aria-current={destinationType === "sgr" ? "page" : undefined}
            className="flex min-h-13 items-center gap-2 border-b-2 border-transparent px-1 text-sm font-semibold text-muted-foreground hover:text-foreground aria-[current=page]:border-primary aria-[current=page]:text-primary"
          >
            <TrainFront className="size-5 shrink-0 text-primary" aria-hidden />
            SGR rides
          </Link>
          <Link
            href="/?type=airport"
            aria-current={destinationType === "airport" ? "page" : undefined}
            className="flex min-h-13 items-center gap-2 border-b-2 border-transparent px-1 text-sm font-semibold text-muted-foreground hover:text-foreground aria-[current=page]:border-primary aria-[current=page]:text-primary"
          >
            <Plane className="size-5 shrink-0 text-primary" aria-hidden />
            Airport rides
          </Link>
        </nav>
        {destinationType === "sgr" && (
          <div
            role="radiogroup"
            aria-label="Journey direction"
            className="relative grid h-9 w-full grid-cols-2 items-center justify-center rounded-lg bg-muted p-[3px] text-muted-foreground"
            onKeyDown={(e) => {
              if (!["ArrowRight", "ArrowLeft", "ArrowDown", "ArrowUp"].includes(e.key)) return;
              e.preventDefault();
              changeDirection(direction === "FROM_TERMINUS" ? "TO_TERMINUS" : "FROM_TERMINUS");
              requestAnimationFrame(() => {
                e.currentTarget.querySelector<HTMLElement>('[role="radio"][aria-checked="true"]')?.focus();
              });
            }}
          >
            <button
              type="button"
              role="radio"
              aria-checked={direction === "FROM_TERMINUS"}
              data-state={direction === "FROM_TERMINUS" ? "active" : "inactive"}
              tabIndex={direction === "FROM_TERMINUS" ? 0 : -1}
              onClick={() => changeDirection("FROM_TERMINUS")}
              className="relative inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-transparent px-2 py-1 text-sm font-medium text-foreground transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 data-[state=active]:bg-transparent! data-[state=active]:shadow-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 dark:text-muted-foreground dark:data-[state=active]:border-input dark:data-[state=active]:bg-input/30 dark:data-[state=active]:text-foreground"
            >
              {direction === "FROM_TERMINUS" && <DirectionPill />}
              <span className="relative z-10 flex items-center gap-1.5">
                <Anchor className="h-3.5 w-3.5" /> From Terminus
              </span>
            </button>
            <button
              type="button"
              role="radio"
              aria-checked={direction === "TO_TERMINUS"}
              data-state={direction === "TO_TERMINUS" ? "active" : "inactive"}
              tabIndex={direction === "TO_TERMINUS" ? 0 : -1}
              onClick={() => changeDirection("TO_TERMINUS")}
              className="relative inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-md border border-transparent px-2 py-1 text-sm font-medium text-foreground transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 focus-visible:outline-1 data-[state=active]:bg-transparent! data-[state=active]:shadow-none [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 dark:text-muted-foreground dark:data-[state=active]:border-input dark:data-[state=active]:bg-input/30 dark:data-[state=active]:text-foreground"
            >
              {direction === "TO_TERMINUS" && <DirectionPill />}
              <span className="relative z-10 flex items-center gap-1.5">
                <Navigation className="h-3.5 w-3.5" /> To Terminus
              </span>
            </button>
          </div>
        )}
      </div>

      <main className="mx-auto w-full max-w-md flex-1 px-4 pt-4 pb-6 sm:max-w-2xl sm:px-6 lg:max-w-5xl">
        <div className="grid gap-y-4 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:items-start lg:gap-x-7">
        <div className="lg:sticky lg:top-20 lg:col-start-1 lg:row-start-1 lg:row-span-2">
          <PickupMap
            stops={airportMode ? visibleAirportMap?.stops : sgrMapPins}
            selectedStopId={airportMode ? visibleAirportMap?.selectedStopId : selectedSgrPin?.id}
            live={!airportMode}
            cabCount={eligibleDriverCount ?? 0}
            fitStops={airportMode ? Boolean(visibleAirportMap?.selectedStopId) : Boolean(selectedSgrPin)}
            onSelectStop={airportMode ? visibleAirportMap?.onSelectStop : (id) => {
              const stop = mapStops.find((point) => point.id === id);
              if (stop) selectSgrStop(stop);
            }}
            routeOrigin={visibleAirportMap?.routeOrigin}
            cabs={visibleAirportMap?.cabs}
            onPickCoordinate={airportMode
              ? visibleAirportMap?.onPickCoordinate
              : sgrPinPicking && charter && homePickup ? pinSgrAddress : undefined}
            showOriginMarker={!airportMode}
            showDrivingDirections={!airportMode || Boolean(visibleAirportMap?.routeOrigin && visibleAirportMap?.selectedStopId)}
            reverse={airportMode ? visibleAirportMap?.reverse : direction === "TO_TERMINUS"}
            caption={airportMode ? "Airport transfer map" : "SGR ride map"}
            detail={airportMode
              ? visibleAirportMap?.detail ?? "Search for an airport."
              : sgrPinPicking
                ? "Tap the map to pin your charter destination."
                : sgrPrivatePin?.name ?? selectedPoint?.point.name ?? "Tap a stop or search by name."}
            heightClassName="h-64 supports-[height:1svh]:h-[clamp(240px,42svh,420px)] lg:h-[min(62vh,540px)]"
          />
        </div>
        <div className="relative z-10 -mt-3 min-w-0 space-y-4 rounded-t-3xl bg-background px-2 pt-5 lg:col-start-2 lg:row-start-1 lg:mt-0 lg:rounded-none lg:px-0 lg:pt-1">
        {airportMode ? (
          <AirportsFlow onMapChange={setAirportMap} />
        ) : <>
        <AnimatePresence mode="popLayout">
          <motion.div
            key={direction}
            initial={{ opacity: 0, y: 8 }}
            animate={{ opacity: 1, y: 0 }}
            exit={{ opacity: 0, y: -8, transition: { duration: DURATION.exit, ease: EASE_IN_OUT } }}
            transition={{ duration: DURATION.move, ease: EASE_OUT }}
            className="space-y-4"
          >
            {bookingCatalogueView === "booking" && <ol aria-label="Booking steps" className="flex items-center gap-2 text-[11px]">
              <li aria-current={journeyStepDone ? undefined : "step"} className={cn("flex items-center gap-1.5", journeyStepDone ? "text-emerald-700" : "font-semibold text-primary")}>
                <span className={cn("grid h-5 w-5 place-items-center rounded-full border text-[10px]", journeyStepDone ? "border-emerald-600 bg-emerald-600 text-white" : "border-primary bg-primary text-primary-foreground")}>
                  {journeyStepDone ? <Check className="h-3 w-3" /> : "1"}
                </span>
                Your journey
              </li>
              <li aria-hidden="true" className="h-px flex-1 bg-border" />
              <li aria-current={journeyStepDone ? "step" : undefined} className={cn("flex items-center gap-1.5", journeyStepDone ? "font-semibold text-primary" : "text-muted-foreground")}>
                <span className={cn("grid h-5 w-5 place-items-center rounded-full border text-[10px]", journeyStepDone ? "border-primary bg-primary text-primary-foreground" : "border-border")}>2</span>
                Ride and cabs
              </li>
            </ol>}

            {bookingCatalogueView === "booking" && selectedPoint && journeyCollapsed && (
              <div className="flex items-center justify-between gap-3 rounded-xl border bg-card px-3.5 py-3" aria-label="Selected journey">
                <div className="min-w-0">
                  <p className="text-[10px] font-medium uppercase tracking-wide text-emerald-700">Journey selected</p>
                  <p className="truncate text-sm font-semibold">
                    {direction === "FROM_TERMINUS" ? "Mombasa Terminus →" : "→ Mombasa Terminus"} {selectedPoint.point.name}
                  </p>
                  <p className="text-xs text-muted-foreground">
                    {fmtDateShort(date)}{selectedTrain ? ` · ${selectedTrain.name} ${selectedTrain.time}` : ""}
                  </p>
                </div>
                <Button type="button" size="sm" variant="outline" className="h-9 shrink-0" onClick={() => setJourneyCollapsed(false)}>
                  Change
                </Button>
              </div>
            )}

            {bookingCatalogueView === "checking" ? (
              <div role="status" className="flex items-center gap-2 rounded-xl border bg-card px-4 py-3 text-sm text-muted-foreground">
                <Loader2 className="h-4 w-4 animate-spin" /> Checking approved stops…
              </div>
            ) : bookingCatalogueView === "closed" ? (
              <section className="rounded-2xl border bg-card p-4" aria-labelledby="catalogue-empty-title">
                <div className="flex items-start gap-3">
                  <span className="grid h-10 w-10 shrink-0 place-items-center rounded-full bg-primary/10 text-primary">
                    <MapPin className="h-5 w-5" />
                  </span>
                  <div className="min-w-0 flex-1">
                    <h2 id="catalogue-empty-title" className="text-balance text-sm font-semibold">Bookings open once this route is published</h2>
                    <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
                      Approved {pointLabelCap.toLowerCase()} stops for this direction are still being published. Your ride options appear here the moment they go live.
                    </p>
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2">
                  <Button type="button" size="sm" variant="outline" onClick={retryCatalogues}>Refresh availability</Button>
                  {hasEligibleDrivers === false && (
                    <p className="text-xs text-muted-foreground"><span className="font-semibold text-foreground">0 pooled cabs</span> · no eligible drivers are available right now</p>
                  )}
                  {hasEligibleDrivers === true && (
                    <p className="text-xs text-muted-foreground">
                      <span className="font-semibold text-foreground">
                        {getApprovedCabReadinessLabel({ hasEligibleDrivers, eligibleDriverCount })}
                      </span>{" "}
                      · approved and ready to take bookings once stops are published
                    </p>
                  )}
                </div>
                <div className="mt-4 border-t pt-3 lg:hidden" aria-label="Madaraka Express timetable">
                  <h3 className="text-sm font-semibold">Madaraka Express times</h3>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {direction === "FROM_TERMINUS" ? "Arrival at Mombasa Terminus" : "Departure from Mombasa Terminus"} · Kenya time
                  </p>
                  {timetableStatus === "loading" && <p role="status" className="mt-2 text-xs text-muted-foreground">Loading train times…</p>}
                  {timetableStatus === "error" && (
                    <p role="alert" className="mt-2 text-xs text-muted-foreground">
                      Train times could not load. <button type="button" className="font-medium text-primary underline underline-offset-2" onClick={retryCatalogues}>Try again</button>
                    </p>
                  )}
                  {timetableStatus === "empty" && <p className="mt-2 text-xs text-muted-foreground">The timetable is being configured.</p>}
                  {timetableStatus === "ready" && trainOptions.length === 0 && <p className="mt-2 text-xs text-muted-foreground">No trains are listed for this date.</p>}
                  {trainOptions.length > 0 && (
                    <ul className="mt-2 grid grid-cols-3 gap-2">
                      {trainOptions.map((train) => (
                        <li key={train.id} className="border-b px-2 py-2">
                          <p className="text-[10px] font-medium text-muted-foreground">{train.name}</p>
                          <p className="text-sm font-semibold tabular-nums">{train.time}</p>
                        </li>
                      ))}
                    </ul>
                  )}
                  <p className="mt-2 text-[10px] text-muted-foreground">Booking opens when approved stops and eligible cabs are available.</p>
                </div>
              </section>
            ) : (
            <div className="space-y-4" hidden={journeyStepDone}>
            {/* Pickup mode: now vs. schedule later */}
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Pickup timing">
              <button
                type="button"
                role="radio"
                aria-checked={pickupMode === "now"}
                onClick={() => { setPickupMode("now"); setBookingStartError(null); }}
                className={cn(
                  "flex items-center gap-2 rounded-2xl border px-3.5 py-3 text-left transition-all duration-200",
                  pickupMode === "now"
                    ? "mireli-pill-active"
                    : "border-border bg-card hover:border-accent/30 hover:bg-accent/10 hover:shadow-sm",
                )}
              >
                <Zap className={cn("h-4 w-4 shrink-0", pickupMode === "now" ? "opacity-90" : "text-muted-foreground")} />
                <span>
                  <span className="block text-sm font-semibold">Pick up now</span>
                  <span className="block text-[10px] text-muted-foreground">Next train today</span>
                </span>
              </button>
              <button
                type="button"
                role="radio"
                aria-checked={pickupMode === "later"}
                onClick={() => {
                  if (pickupMode === "now") {
                    setDate(date);
                    setTrainKey(trainKey);
                  }
                  setPickupMode("later");
                  setBookingStartError(null);
                }}
                className={cn(
                  "flex items-center gap-2 rounded-2xl border px-3.5 py-3 text-left transition-all duration-200",
                  pickupMode === "later"
                    ? "mireli-pill-active"
                    : "border-border bg-card hover:border-accent/30 hover:bg-accent/10 hover:shadow-sm",
                )}
              >
                <CalendarDays className={cn("h-4 w-4 shrink-0", pickupMode === "later" ? "opacity-90" : "text-muted-foreground")} />
                <span>
                  <span className="block text-sm font-semibold">Schedule later</span>
                  <span className="block text-[10px] text-muted-foreground">Pick a date &amp; train</span>
                </span>
              </button>
            </div>

            {/* Date */}
            <div>
              <div className="mb-2 flex items-center gap-1.5 text-xs uppercase tracking-wide text-muted-foreground">
                <CalendarDays className="h-3.5 w-3.5" />
                {direction === "FROM_TERMINUS" ? "Travelling on which date?" : "Catching the train on which date?"}
              </div>
              {pickupMode === "now" ? (
                <p className="rounded-lg border bg-accent/5 px-3 py-2 text-xs text-muted-foreground" role="status">
                  Today &middot; {fmtDateShort(todayStr())} &mdash; we&rsquo;ll assign the next train still catchable.
                </p>
              ) : (
                <DatePicker value={date} onChange={(nextDate) => { setDate(nextDate); setTrainKey(null); setBookingStartError(null); }} />
              )}
            </div>

            {/* Train selector */}
            <div>
              <div className="mb-2 flex items-center gap-1.5 text-xs uppercase tracking-wide text-muted-foreground">
                <TrainIcon className="h-3.5 w-3.5" />
                {direction === "FROM_TERMINUS" ? "Arriving on which train?" : "Catching which train?"}
              </div>
              {pickupMode === "now" && nextTrainKey && (
                <p className="mb-2 rounded-lg border bg-accent/5 px-3 py-2 text-xs text-muted-foreground" role="status">
                  Auto-picked the next train at Mombasa Terminus &mdash; switch below if you prefer another.
                </p>
              )}
              {pickupMode === "now" && !nextTrainKey && (
                <p className="mb-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950" role="status">
                  No more trains are catchable today. Switch to &ldquo;Schedule later&rdquo; to book for another day.
                </p>
              )}
              {timetableStatus === "loading" && <p className="text-xs text-muted-foreground">Loading train times…</p>}
              {timetableStatus === "error" && (
                <p className="rounded-lg border border-destructive/30 bg-destructive/5 p-3 text-xs text-muted-foreground">
                  Train times could not load. <button type="button" className="font-medium text-primary underline underline-offset-2" onClick={retryCatalogues}>Try again</button>
                </p>
              )}
              {timetableStatus === "empty" && (
                <p className="rounded-lg border border-dashed p-3 text-xs text-muted-foreground">
                  The train timetable is being configured. Booking will open when the schedule is published.
                </p>
              )}
              {timetableStatus === "ready" && trainOptions.length === 0 && (
                <p className="text-xs text-muted-foreground">No trains are configured for this direction yet.</p>
              )}
              <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1">
                {trainOptions.map((t) => (
                  <TrainPill
                    key={t.key}
                    time={t.time}
                    label={t.label}
                    name={t.name}
                    active={trainKey === t.key}
                    onClick={() => {
                      if (pickupMode === "now" && t.key !== trainKey) {
                        setDate(date);
                        setPickupMode("later");
                      }
                      setTrainKey(t.key);
                      if (selectedPoint) setJourneyCollapsed(true);
                    }}
                  />
                ))}
              </div>
            </div>

            {/* Point picker */}
            <div>
              <div className="mb-2 flex items-center justify-between">
                <div className="flex items-center gap-1.5 text-xs uppercase tracking-wide text-muted-foreground">
                  <MapPin className="h-3.5 w-3.5" /> {pointLabelCap} point
                </div>
                {selectedPoint && (
                  <button onClick={() => {
                    setSelectedPoint(null);
                    setHomePickup(false);
                    setTrips(null);
                    setLoadedQuery(null);
                    setTripsStatus("loading");
                    setJourneyCollapsed(false);
                  }} className="text-[11px] text-primary hover:underline">
                    Clear selection
                  </button>
                )}
              </div>
              <div className="space-y-1.5">
                {routesStatus === "error" && (
                  <div className="flex items-center justify-between gap-3 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-950" role="status">
                    <span>We couldn’t check the full point list. Search to see whether your stop is available.</span>
                    <button type="button" className="shrink-0 font-medium underline underline-offset-2" onClick={retryCatalogues}>Retry</button>
                  </div>
                )}
                <Popover
                    open={pointPickerOpen}
                    onOpenChange={(open) => {
                      setPointPickerOpen(open);
                      setPointSearchStatus("idle");
                      if (!open) {
                        setPointSearch("");
                        setPointMatches([]);
                        setPointSearchHasMore(false);
                      }
                    }}
                  >
                    <PopoverTrigger asChild>
                      <Button
                        ref={pointPickerTrigger}
                        id="booking-point"
                        type="button"
                        variant="outline"
                        role="combobox"
                        aria-expanded={pointPickerOpen}
                        aria-label={`${pointLabelCap} point`}
                        className="h-12 w-full justify-between rounded-xl bg-card px-4 text-left font-normal shadow-sm"
                      >
                        <span className="flex min-w-0 items-center gap-2">
                          <MapPin className="h-4 w-4 shrink-0 text-primary" />
                          <span className={cn("truncate", !selectedPoint && "text-muted-foreground")}>
                            {selectedPoint?.point.name ?? `Choose a ${pointLabelCap.toLowerCase()} point`}
                          </span>
                        </span>
                        <ChevronsUpDown className="ml-2 h-4 w-4 shrink-0 opacity-50" />
                      </Button>
                    </PopoverTrigger>
                    <PopoverContent className="w-[var(--radix-popover-trigger-width)] p-0" align="start">
                      <Command shouldFilter={false}>
                        <CommandInput
                          value={pointSearch}
                          maxLength={MAX_STAGE_SEARCH_LENGTH}
                          disabled={routesStatus === "ready" && pointCount === 0}
                          onValueChange={(value) => {
                            setPointSearch(value);
                            setPointMatches([]);
                            setPointSearchStatus(
                              routesStatus === "ready" && pointCount === 0
                                ? "empty"
                                : value.trim().length === 0 || isStageSearchReady(value) ? "loading" : "idle",
                            );
                            setPointSearchHasMore(false);
                          }}
                          placeholder={routesStatus === "ready" && pointCount === 0
                            ? "No designated stages published yet"
                            : `Search stops or pick a suggested ${pointLabelCap.toLowerCase()} point`}
                        />
                        <CommandList className="max-h-60">
                          {routesStatus === "ready" && pointCount === 0 && (
                            <p className="px-3 py-5 text-center text-sm text-muted-foreground" role="status">
                              No designated pickup or drop-off stages are published yet. Booking will open when the approved route locations are ready.
                            </p>
                          )}
                          {!(routesStatus === "ready" && pointCount === 0) && pointSearch.trim().length === 0 && pointSearchStatus !== "ready" && (
                            <p className="px-3 py-5 text-center text-sm text-muted-foreground" role="status">
                              {pointSearchStatus === "loading" ? "Finding nearby stops…" : "Type at least two letters to find a stop."}
                            </p>
                          )}
                          {!(routesStatus === "ready" && pointCount === 0) && pointSearch.trim().length > 0 && pointSearch.trim().length < MIN_STAGE_SEARCH_LENGTH && (
                            <p className="px-3 py-5 text-center text-sm text-muted-foreground" role="status">
                              Type one more letter to search.
                            </p>
                          )}
                          {!(routesStatus === "ready" && pointCount === 0) && pointSearchStatus === "loading" && pointSearch.trim().length >= MIN_STAGE_SEARCH_LENGTH && (
                            <p className="px-3 py-5 text-center text-sm text-muted-foreground">Searching points…</p>
                          )}
                          {!(routesStatus === "ready" && pointCount === 0) && pointSearchStatus === "error" && (
                            <p className="px-3 py-5 text-center text-sm text-muted-foreground" role="alert">
                              Points could not load. <button type="button" className="font-medium text-primary underline" onClick={() => { setPointSearchStatus("loading"); setPointSearchRetry((attempt) => attempt + 1); }}>Try again</button>
                            </p>
                          )}
                          {!(routesStatus === "ready" && pointCount === 0) && pointSearchStatus === "empty" && (
                            <p className="px-3 py-5 text-center text-sm text-muted-foreground">
                              No matching stop. Try another area or stop name.
                            </p>
                          )}
                          {pointGroups.map(({ route, coast, points }) => (
                            <CommandGroup
                              key={route.id}
                              heading={`${coast === "south" ? "South Coast" : "North Coast"} · ${route.name.replace("Mombasa Terminus ↔ ", "").replace(" (Mtwapa · Malindi)", "")}${pointSearch.trim().length === 0 ? " · suggested" : ""}`}
                            >
                              {points.map((point) => (
                                <CommandItem
                                  key={point.id}
                                  value={`${coast} ${route.name} ${point.name}`}
                                  onSelect={() => selectSgrStop(point)}
                                  className="min-h-11"
                                >
                                  <Check className={cn("h-4 w-4", selectedPoint?.point.id === point.id ? "opacity-100" : "opacity-0")} />
                                  <span className="min-w-0 flex-1 truncate">{point.name}</span>
                                </CommandItem>
                              ))}
                            </CommandGroup>
                          ))}
                        </CommandList>
                        {pointSearchHasMore && pointSearchStatus === "ready" && (
                          <p className="border-t px-3 py-2 text-xs text-muted-foreground">
                            Showing 12 stops. Search by name to find another stop.
                          </p>
                        )}
                      </Command>
                    </PopoverContent>
                </Popover>
                {selectedPoint && (
                  <p className="px-1 text-[11px] text-muted-foreground">
                    {selectedPoint.coast === "south" ? "South Coast" : "North Coast"} · fare shown with your ride options
                  </p>
                )}
                {!selectedPoint && routesStatus === "ready" && pointCount > 0 && (
                  <p className="px-1 text-[11px] text-muted-foreground">
                    Choose a stop to see ride options and cabs for that route.
                  </p>
                )}
              </div>
            </div>
            </div>
            )}

            {bookingCatalogueView === "booking" && selectedPoint && (
              <section className="space-y-2" aria-labelledby="vehicle-choice-title">
                <div>
                  <h2 id="vehicle-choice-title" className="text-sm font-semibold">Choose your vehicle</h2>
                  <p className="mt-0.5 text-[11px] text-muted-foreground">Stage fares are itemized by vehicle size; address quotes can change the total.</p>
                </div>
                <div className="grid gap-2.5 sm:grid-cols-2" role="group" aria-label="Choose a vehicle type">
                  {vehicleChoices.map(({ id, cabType, capacity, category, supplyCount, bookableCount, quoteDetails, unpricedCount }) => {
                    const noSupply = Boolean(trainKey) && !loading && tripsStatus !== "error" && supplyCount === 0;
                    const selected = selectedVehicleOptionId === id;
                    const availability = !trainKey
                      ? "Choose a departure to check availability"
                      : loading
                        ? "Checking route availability…"
                      : tripsStatus === "error"
                        ? "Availability could not load"
                        : noSupply
                          ? "No matching vehicles on this route and departure"
                          : bookableCount > 0
                            ? `${bookableCount} available ride${bookableCount === 1 ? "" : "s"} on this route`
                            : "No bookable ride for this departure";

                    return (
                      <button
                        key={id}
                        type="button"
                        disabled={!trainKey || loading || tripsStatus === "error" || noSupply}
                        aria-pressed={selected}
                        onClick={() => {
                          if (vehicleSelectionKey) setVehicleChoice({ key: vehicleSelectionKey, optionId: id, category });
                          if (isPerRideVehicle(category)) setCharter(false);
                        }}
                        className={cn(
                          "group min-w-0 rounded-2xl border p-3 text-left shadow-sm transition-all disabled:cursor-not-allowed",
                          selected
                            ? "border-primary bg-primary/5 ring-1 ring-primary/25 shadow-md"
                            : "border-border bg-card hover:border-primary/45 hover:shadow-md",
                          noSupply && "border-dashed bg-muted/60 text-muted-foreground shadow-none",
                          loading && "animate-pulse",
                        )}
                      >
                        <span className="flex items-start gap-3">
                          <span className={cn("flex h-11 w-12 shrink-0 items-center justify-center rounded-xl", noSupply ? "bg-muted" : "bg-primary/10")}>
                            <VehicleTypeIcon category={category} className={cn("h-7 w-9", noSupply ? "text-muted-foreground" : "text-primary")} />
                          </span>
                          <span className="min-w-0 flex-1">
                            <span className="flex items-start justify-between gap-2">
                              <span className="block min-w-0 truncate text-sm font-semibold leading-5" title={cabType}>{cabType}</span>
                              {selected && <Check className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-label="Selected" />}
                            </span>
                            <span className="mt-0.5 block text-[11px] leading-4 text-muted-foreground">
                              {capacity === null
                                ? isPerRideVehicle(category) ? "Fare charged per ride" : "Capacity and fare pending"
                                : `${capacity} seat${capacity === 1 ? "" : "s"}${isPerRideVehicle(category) ? " · fare per ride" : " · fare per seat"}`}
                            </span>
                            <span className={cn("mt-1 block text-[11px] font-medium", noSupply ? "text-muted-foreground" : tripsStatus === "error" ? "text-amber-700" : "text-primary")}>
                              {loading && <Loader2 className="mr-1 inline h-3 w-3 animate-spin" />}
                              {availability}
                            </span>
                          </span>
                        </span>

                        {quoteDetails.length > 0 && (
                          <span className="mt-3 block space-y-2 border-t pt-2.5">
                            {quoteDetails.map((quote) => (
                              <span key={quote.key} className="block rounded-lg bg-background/80 px-2.5 py-2">
                                <span className="flex items-center justify-between gap-2">
                                  <span className="min-w-0 truncate text-[11px] font-medium" title={quote.cabType}>
                                    {quote.cabType}{!quote.perRide && ` · ${quote.capacity} seats`}
                                  </span>
                                  <span className="shrink-0 text-xs font-bold tabular-nums text-primary">{ksh(quote.total)}</span>
                                </span>
                                <span className="mt-0.5 block text-[10px] leading-4 text-muted-foreground">
                                  {quote.quoteCharter
                                    ? quote.stageCharter
                                      ? <>Driver fare {ksh(quote.driverFare)} + Mi-Reli fee {ksh(quote.platformFee)} = {ksh(quote.total)} · VAT {ksh(quote.vat)} withheld from driver fare</>
                                      : <>Address charter {ksh(quote.driverFare)} + VAT {ksh(quote.vat)} · Mi-Reli fee included in the platform share</>
                                    : <>{homePickup ? "Stage estimate · " : ""}Driver {ksh(quote.driverFare)}{quote.perRide ? " / ride" : " / seat"} + Mi-Reli {ksh(quote.platformFee)} = {ksh(quote.total)}{quote.perRide ? " / ride" : " / seat"}{homePickup && " · routed distance quote added"}</>}
                                </span>
                              </span>
                            ))}
                          </span>
                        )}
                        {unpricedCount > 0 && (
                          <span className="mt-2 block rounded-lg bg-amber-50 px-2.5 py-2 text-[10px] leading-4 text-amber-900">
                            Fare details need confirmation for {unpricedCount} vehicle size{unpricedCount === 1 ? "" : "s"}.
                          </span>
                        )}
                        {loading && <span className="sr-only">Checking matching rides.</span>}
                      </button>
                    );
                  })}
                </div>
                {tripsStatus === "error" && !loading && (
                  <div className="flex items-center justify-between gap-3 rounded-xl border bg-card px-3 py-2.5 text-xs text-muted-foreground">
                    <span>Vehicle availability could not load.</span>
                    <button
                      type="button"
                      onClick={() => setTripRefreshKey((value) => value + 1)}
                      className="shrink-0 font-medium text-primary underline underline-offset-4"
                    >
                      Check again
                    </button>
                  </div>
                )}
              </section>
            )}

            {/* Ride type and door service: compact choices with explicit states. */}
            {bookingCatalogueView === "booking" && selectedPoint && selectedVehicleCategory && <section className="space-y-2.5" aria-labelledby="ride-options-title">
              <h2 id="ride-options-title" className="text-sm font-semibold">Choose your ride</h2>
              <div className={cn("grid gap-2", isPerRideVehicle(selectedVehicleCategory) ? "grid-cols-1" : "grid-cols-2")}>
                <button
                  type="button"
                  aria-pressed={!charter}
                  onClick={() => {
                    setCharter(false);
                    setHomePickup(false);
                    setSgrAddress(null);
                    setSgrAddressText("");
                    setSgrPinPicking(false);
                  }}
                  className={cn("border-b-2 border-transparent p-3 text-left transition-colors", !charter ? "border-primary bg-primary/5" : "hover:border-primary/40")}
                >
                  <span className="flex items-center gap-2">
                    {isPerRideVehicle(selectedVehicleCategory) ? <VehicleTypeIcon category={selectedVehicleCategory} className="h-4 w-5 shrink-0 text-primary" /> : <Users className="h-4 w-4 shrink-0 text-primary" />}
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">{isPerRideVehicle(selectedVehicleCategory) ? "Book a ride" : "Hail a seat"}</span>
                      <span className="block text-[11px] text-muted-foreground">{isPerRideVehicle(selectedVehicleCategory) ? "One passenger · listed fare per ride" : "Share with other passengers"}</span>
                    </span>
                  </span>
                </button>
                {selectedVehicleCategory && !isPerRideVehicle(selectedVehicleCategory) && <button
                  type="button"
                  aria-pressed={charter}
                  onClick={() => setCharter(true)}
                  className={cn("border-b-2 border-transparent p-3 text-left transition-colors", charter ? "border-primary bg-primary/5" : "hover:border-primary/40")}
                >
                  <span className="flex items-center gap-2">
                    <Crown className="h-4 w-4 shrink-0 text-violet-600" />
                    <span className="min-w-0">
                      <span className="block truncate text-sm font-medium">Charter the whole cab</span>
                      <span className="block text-[11px] text-muted-foreground">Your group · no distance fee</span>
                    </span>
                  </span>
                </button>}
              </div>

              <fieldset className="space-y-1.5">
                <legend className="text-xs font-medium text-muted-foreground">
                  {direction === "FROM_TERMINUS" ? "Drop-off location" : "Pickup location"}
                </legend>
                <div role="group" aria-label={`${pointLabelCap} preference`} className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    aria-pressed={!homePickup}
                    onClick={() => {
                      setHomePickup(false);
                      setSgrAddress(null);
                      setSgrAddressText("");
                      setSgrPinPicking(false);
                    }}
                    className={cn("min-h-[60px] border-b-2 border-transparent px-2.5 py-2 text-left transition-colors", !homePickup ? "border-primary bg-primary/5" : "hover:border-primary/40")}
                  >
                    <span className="flex items-center gap-1.5 text-xs font-semibold">
                      <MapPin className="h-3.5 w-3.5 shrink-0 text-primary" /> At the SGR stage
                    </span>
                    <span className="mt-0.5 block truncate text-[10px] text-muted-foreground">
                      {selectedPoint?.point.name ?? "Choose a stop first"}
                    </span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={homePickup}
                    disabled={!selectedPoint || (!charter && !offstageQuoteRouteIds.includes(selectedPoint.route.id))}
                    onClick={() => {
                      if (!homePickup) {
                        setSgrAddress(null);
                        setSgrAddressText("");
                      }
                      setHomePickup(true);
                    }}
                    className={cn("min-h-[60px] border-b-2 border-transparent px-2.5 py-2 text-left transition-colors disabled:cursor-not-allowed disabled:opacity-55 disabled:active:scale-100", homePickup ? "border-primary bg-primary/5" : "hover:border-primary/40")}
                  >
                    <span className="flex items-center gap-1.5 text-xs font-semibold">
                      <HomeIcon className="h-3.5 w-3.5 shrink-0 text-primary" /> At my address
                    </span>
                    <span className="mt-0.5 block text-[10px] leading-snug text-muted-foreground">
                      {!selectedPoint
                        ? "Choose a designated stage first"
                        : charter
                          ? "Premium charter · destination price"
                          : offstageQuoteRouteIds.includes(selectedPoint.route.id)
                            ? "Shared ride · distance surcharge quoted from your address"
                            : "Address rides are not enabled for this route yet"}
                    </span>
                  </button>
                </div>
                {homePickup && charter && (
                  <div className="space-y-2 rounded-xl border bg-card p-3">
                    <Label htmlFor="sgr-charter-address" className="text-xs font-semibold">Where to?</Label>
                    <Input
                      id="sgr-charter-address"
                      value={sgrAddressText}
                      maxLength={200}
                      autoComplete="street-address"
                      onChange={(event) => {
                        setSgrAddressText(event.target.value);
                        setSgrAddress(null);
                        setBookingStartError(null);
                      }}
                      placeholder="Search for an address, hotel or landmark"
                    />
                    <PassengerPlaceLookup address={sgrAddressText} onSelect={selectSgrAddress} />
                    <Button
                      type="button"
                      variant={sgrPinPicking ? "default" : "outline"}
                      className="min-h-11 rounded-full"
                      onClick={() => {
                        setBookingStartError(null);
                        setSgrPinPicking((picking) => !picking);
                      }}
                    >
                      <MapPin className="size-4" aria-hidden />
                      {sgrPinPicking ? "Tap the map to place the pin" : "Pin destination on map"}
                    </Button>
                    <p role="status" className="text-[11px] leading-relaxed text-muted-foreground">
                      {sgrPinPicking
                        ? "Tap the map to set the exact destination."
                        : sgrAddress
                          ? `Destination selected: ${sgrAddress.address}. The premium price uses the nearest configured SGR stage; no distance surcharge is added.`
                          : "Search for a place or pin your destination anywhere on the map."}
                    </p>
                  </div>
                )}
              </fieldset>

              <div className="flex items-center justify-between rounded-xl border bg-card px-3.5 py-3">
                <span>
                  <span className="block text-xs text-muted-foreground">
                    {homePickup && !charter
                      ? `Stage fare${seats > 1 ? ` · ${seats} seats` : ""} · distance quote added in booking`
                      : `Estimated total${charter ? homePickup ? " · address charter · VAT added" : " · stage charter · VAT withheld from driver" : seats > 1 ? ` · ${seats} seats` : ""}`}
                  </span>
                  <span className="block text-[11px] text-muted-foreground">
                    {selectedPoint
                      ? charter
                        ? homePickup
                          ? `${ksh(farePreview.platformFee)} fee included in Mireli's 10% share`
                          : `${ksh(farePreview.platformFee)} Mi-Reli fee for the cab · VAT withheld from driver fare`
                        : selectedVehicleCategory && isPerRideVehicle(selectedVehicleCategory)
                          ? `${ksh(farePreview.platformFee)} Mi-Reli fee per ride`
                          : `${ksh(bookingFeeAmount)} × ${seats} seat${seats === 1 ? "" : "s"} = ${ksh(farePreview.platformFee)} Mi-Reli fee`
                      : homePickup && !charter
                        ? "KSh 50 per half-kilometre per seat is added from the nearest stage"
                        : "Final amount shown before payment"}
                  </span>
                </span>
                <span className="text-lg font-bold tabular-nums text-primary">
                  {!selectedPoint
                    ? "Choose a point"
                    : charter && !farePreview.hasCharterCab
                      ? "Choose a bookable cab"
                    : (charter && visibleTrips.some((trip) => trip.capacity !== visibleTrips[0]?.capacity)) || farePreview.hasVariableSharedFare
                        ? `From ${ksh(farePreview.total)}`
                        : ksh(farePreview.total)}
                </span>
              </div>
            </section>}

            {/* Seats (pooled only) */}
            {bookingCatalogueView === "booking" && selectedPoint && selectedVehicleCategory && !charter && (
              <div>
                <div className="mb-2 flex items-center gap-1.5 text-xs uppercase tracking-wide text-muted-foreground">
                  <Users className="h-3.5 w-3.5" /> How many seats?
                </div>
                <SeatStepper value={seats} onChange={setSeats} min={1} max={seatCap} />
                {!loading && visibleTrips.length > 0 && (
                  <p className="mt-1 text-[11px] text-muted-foreground">
                    Up to {seatCap} {seatCap === 1 ? "seat" : "seats"} can be booked on the cabs listed below.
                  </p>
                )}
                {me?.passenger?.isGuest && (
                  <p className="mt-1 text-[11px] text-amber-700">
                    You can only book up to 1 seat without logging in. Login to book more seats.
                  </p>
                )}
              </div>
            )}

            {/* Available cabs */}
            {bookingCatalogueView === "booking" && selectedVehicleCategory && (selectedPoint || (hasEligibleDrivers === false && routesStatus !== "loading" && routesStatus !== "empty")) && <div className="space-y-2">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-medium">
                  {charter ? "Available for charter" : "Available pooled cabs"}
                </h3>
                <span className="text-xs text-muted-foreground">
                  {getCabAvailabilityCountLabel({
                    loading,
                    status: tripsStatus,
                    hasEligibleDrivers,
                    cabCount: visibleTrips.length,
                    hasSelectedPoint: !!selectedPoint,
                  })}
                </span>
              </div>

              {bookingStartError && (
                <p className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs leading-relaxed text-amber-950" role="alert">
                  {bookingStartError}
                </p>
              )}

              {loading && (
                <div role="status" className="flex items-center gap-2 rounded-xl border bg-card px-4 py-3 text-sm text-muted-foreground">
                  <Loader2 className="h-4 w-4 animate-spin" /> Checking available cabs…
                </div>
              )}

              {!loading && tripsStatus === "error" && (
                <Card>
                  <CardContent className="flex items-center justify-between gap-3 p-4 text-sm text-muted-foreground">
                    <span>Cab availability could not load.</span>
                    <Button type="button" size="sm" variant="outline" onClick={refreshTrips}>Try again</Button>
                  </CardContent>
                </Card>
              )}

              {!loading && tripsStatus !== "error" && visibleTrips.length === 0 && (
                <Card>
                  <CardContent className="py-5 text-center text-sm text-muted-foreground">
                    {!trainKey
                      ? "Choose a train to see cabs for your journey."
                      : hasEligibleDrivers === false
                        ? "No eligible drivers are available to serve bookings right now."
                        : !selectedPoint
                        ? `Choose a ${pointLabelCap.toLowerCase()} point to see cabs serving that stop.`
                        : alternativeRoutes.length
                          ? "Cabs for this train serve other routes. Choose a stop on one of those routes if it works for you."
                          : charter
                            ? "No whole cab is available for this train. Try a shared ride, another train or another date."
                            : "No bookable cab serves this stop for the selected train. Try another train or date."}
                    {trainKey && alternativeRoutes.length > 0 && (
                      <div className="mt-3 flex flex-wrap justify-center gap-2">
                        {alternativeRoutes.map(([routeId, routeName]) => (
                          <Button key={routeId} type="button" size="sm" variant="outline" onClick={() => {
                            // Restore the visible popover trigger before opening it.
                            flushSync(() => setJourneyCollapsed(false));
                            const trigger = pointPickerTrigger.current;
                            trigger?.focus();
                            if (trigger?.getAttribute("aria-expanded") === "false") trigger.click();
                            setPointSearch(routeName.slice(0, MAX_STAGE_SEARCH_LENGTH));
                          }}>
                            Stops on {routeName.replace(/^Mombasa Terminus\s*[↔–—-]\s*/, "")}
                          </Button>
                        ))}
                      </div>
                    )}
                  </CardContent>
                </Card>
              )}

              {!loading &&
                visibleTrips.map((trip, index) => (
                  <motion.div
                    key={trip.id}
                    layout
                    initial={{ opacity: 0, y: 10 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, scale: 0.97 }}
                    transition={{ duration: DURATION.move, delay: index * STAGGER_MS, ease: EASE_OUT }}
                    whileTap={{ scale: PRESS_SCALE, transition: { duration: DURATION.press } }}
                  >
                    <CabCard
                      trip={trip}
                      pointName={homePickup && charter && sgrAddress ? sgrAddress.name : pricingPoint?.name}
                      pointFare={pricingPoint?.fare}
                      seats={seats}
                      charter={charter}
                      homePickup={homePickup}
                      hasPoint={!!selectedPoint}
                      paymentChecking={checkingPayment}
                      onBook={() => openBooking(trip)}
                    />
                  </motion.div>
                ))}
            </div>}

            {/* My bookings */}
            {myBookingsLoadError && (
              <Card role="alert">
                <CardContent className="flex items-center justify-between gap-3 p-3 text-sm">
                  <span className="text-muted-foreground">
                    We couldn&apos;t refresh your bookings. Any ride already shown may be out of date.
                  </span>
                  <Button type="button" size="sm" variant="outline" className="shrink-0" onClick={() => void loadMyBookings()}>
                    Try again
                  </Button>
                </CardContent>
              </Card>
            )}
            {myBookings.length > 0 && (
              <div className="space-y-2 pt-2">
                <h3 className="flex items-center gap-1.5 text-sm font-medium">
                  <TicketIcon className="h-4 w-4" /> My bookings
                </h3>
                {myBookings.map((b) => (
                  <Card key={b.id} className={cn(b.isCharter && "border-violet-300 bg-violet-50/30", b.status === "awaiting_payment" && "border-amber-300 bg-amber-50/30")}>
                    <CardContent className="flex items-center justify-between gap-3 p-3">
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2 text-sm font-medium">
                          <span>{b.stageName ?? b.code}</span>
                          {b.isCharter && <CharterBadge />}
                          <DotBadge status={b.status} />
                        </div>
                        <div className="mt-0.5 text-xs text-muted-foreground">
                          {b.departureAt ? fmtTime(b.departureAt) : "awaiting allocation"}
                          {b.driver ? ` · ${b.driver.name} · ${b.driver.plate}` : ""}
                        </div>
                        <div className="mt-0.5 text-xs font-medium tabular-nums">
                          {ksh(b.cashDue)}
                          {b.status === "awaiting_payment" && <span className="font-normal text-muted-foreground"> by M-Pesa</span>}
                        </div>
                      </div>
                      {b.status === "awaiting_payment" ? (
                        <Button size="sm" className="h-8 shrink-0" onClick={() => setPayFor(b)}>
                          Pay now
                        </Button>
                      ) : (
                        <Button size="sm" variant="outline" className="h-8 shrink-0" onClick={() => router.push("/bookings")}>
                          Manage
                        </Button>
                      )}
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </motion.div>
        </AnimatePresence>
        </>}
        </div>

        {destinationType === "sgr" && <aside className="mt-6 hidden space-y-4 lg:col-start-2 lg:row-start-2 lg:block">
          <section className="border-b pb-4">
            <h2 className="text-sm font-semibold">How booking works</h2>
            <ol className="mt-2 space-y-2 text-xs leading-relaxed text-muted-foreground">
              <li><span className="font-semibold text-foreground">1.</span> Choose a direction and date, then an approved stop.</li>
              <li><span className="font-semibold text-foreground">2.</span> Pick a shared ride or a private cab  the full fare shows before you pay.</li>
              <li><span className="font-semibold text-foreground">3.</span> Pay at checkout. We only show cabs with an approved driver available.</li>
            </ol>
          </section>

          <section className="border-b pb-4">
            <h2 className="text-sm font-semibold">Need help?</h2>
            <p className="mt-1 text-xs leading-relaxed text-muted-foreground">
              Questions about a ride, a stop, or your booking? Write to us.
            </p>
            <SupportEmailLink variant="help" />
          </section>
        </aside>}
        </div>
      </main>

      <SiteFooter />
      <InstallPrompt />

      <BookingSheet
        open={sheetOpen}
        onAddressPreview={setSgrAddress}
        onClose={() => {
          setSheetOpen(false);
          refreshTrips();
          loadMyBookings();
        }}
        draft={draft}
        onBooked={() => {
          refreshTrips();
          loadMyBookings();
        }}
      />

      {payFor && (
        <PaySheet
          open={!!payFor}
          onClose={() => {
            setPayFor(null);
            loadMyBookings();
          }}
          booking={{
            id: payFor.id,
            code: payFor.code,
            cashDue: payFor.cashDue,
            stageName: payFor.stageName,
            departureAt: payFor.departureAt,
          }}
          onPaid={loadMyBookings}
        />
      )}
    </div>
  );
}

function CabCard({
  trip,
  pointName,
  pointFare,
  seats,
  charter,
  homePickup,
  hasPoint,
  paymentChecking,
  onBook,
}: {
  trip: BookableTrip;
  pointName?: string;
  pointFare?: number;
  seats: number;
  charter: boolean;
  homePickup: boolean;
  hasPoint: boolean;
  paymentChecking: boolean;
  onBook: () => void;
}) {
  const booked = trip.capacity - trip.seatsLeft;
  const approvedStageFare = pointFare == null ? null : getStageFareForVehicle({
    stageName: pointName ?? "",
    cabType: trip.vehicle?.cabType,
    capacity: trip.capacity,
    fallbackFare: pointFare,
  });
  const baseFare = approvedStageFare == null
    ? 0
    : charter
      ? homePickup
        ? calculateCharterFare(trip.capacity, approvedStageFare)
        : calculateStageCharterDriverFare(trip.capacity, approvedStageFare)
      : calculateSharedFare(approvedStageFare, trip.capacity, seats);
  const vatAmount = charter
    ? homePickup ? calculateCharterVat(baseFare) : calculateIncludedVat(baseFare)
    : 0;
  // Shared door-to-door quotes use the server's routed distance and are
  // intentionally not estimated from the legacy fixed stage surcharge.
  const surcharge = 0;
  const platformFee = charter && !homePickup
    ? (trip.platformFeeAmount ?? DEFAULT_BOOKING_FEE_AMOUNT) * trip.capacity
    : calculateVehicleBookingFee({
      cabType: trip.vehicle?.cabType,
      configuredPerSeatFee: trip.platformFeeAmount ?? DEFAULT_BOOKING_FEE_AMOUNT,
      seats,
      charter,
    });
  const fare = baseFare + (charter ? homePickup ? vatAmount : platformFee : 0) + surcharge + (hasPoint && !charter ? platformFee : 0);
  const insufficientSeats = charter ? trip.seatsLeft !== trip.capacity : trip.seatsLeft < seats;
  const full = insufficientSeats || !trip.bookable || approvedStageFare === null;

  return (
    <article className="space-y-2.5 border-b py-4">
      <div className="flex items-start justify-between gap-2">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold">{pointName ?? trip.routeName}</span>
            <DotBadge status={trip.status} />
          </div>
          <div className="mt-0.5 flex items-center gap-1 text-[11px] text-muted-foreground">
            <Clock className="h-3 w-3" />
            {trip.direction === "TO_TERMINUS"
              ? `Leaves the stage ${fmtTime(trip.departureAt)} · be there by then`
              : `Cab departs ${fmtTime(trip.departureAt)}`}
          </div>
        </div>
        <div className="shrink-0 text-right">
          <div className="text-[10px] uppercase tracking-wide text-muted-foreground">
                {charter ? homePickup ? "Address charter · VAT added" : "Stage charter · no VAT added" : homePickup ? "Stage fare + distance" : vehicleCategoryFromCabType(trip.vehicle?.cabType) && isPerRideVehicle(vehicleCategoryFromCabType(trip.vehicle?.cabType)) ? "Ride fare" : seats > 1 ? `${seats} seats` : "Fare"}
          </div>
          <div className="font-bold tabular-nums text-primary">{ksh(fare)}</div>
          {hasPoint && (
            <div className="text-[10px] text-muted-foreground">
              {charter
                ? homePickup
                  ? <>{ksh(platformFee)} fee in the 10% share · VAT {ksh(vatAmount)} added</>
                  : <>{ksh(platformFee)} Mi-Reli fee · VAT {ksh(vatAmount)} withheld from driver fare</>
                : isPerRideVehicle(vehicleCategoryFromCabType(trip.vehicle?.cabType))
                  ? `${ksh(platformFee)} Mi-Reli fee per ride`
                  : `${ksh(trip.platformFeeAmount)} × ${seats} Mi-Reli fee`}
            </div>
          )}
        </div>
      </div>
      <div className="flex items-center justify-between gap-3">
        <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
          {trip.train && (
            <span className="inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-secondary-foreground">
              <TrainIcon className="h-3 w-3" />
              {trip.direction === "FROM_TERMINUS"
                ? `Meets the ${trip.train.name} · MTM ${trip.train.mtmTime}`
                : `Catches the ${trip.train.name} · MTM ${trip.train.mtmTime}`}
            </span>
          )}
          {trip.direction === "TO_TERMINUS" && (
            <span className="inline-flex items-center gap-1 text-[11px] text-muted-foreground">
              <Navigation className="h-3 w-3" /> reaches MTM {fmtTime(trip.terminusAt)}
            </span>
          )}
          {trip.vehicle?.cabType && (
            <span className="inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-0.5 text-[11px] font-medium text-secondary-foreground">
              <VehicleTypeIcon category={vehicleCategoryFromCabType(trip.vehicle.cabType)} className="h-3 w-4" />
              {trip.vehicle.cabType}
            </span>
          )}
        </div>
        <SeatMeter booked={booked} capacity={trip.capacity} />
      </div>
      <Button variant="accent" className="min-h-11 w-full rounded-full" size="sm" disabled={full || !hasPoint || paymentChecking} onClick={onBook}>
        {paymentChecking
          ? "Checking checkout…"
          : !hasPoint
          ? `Choose a ${trip.pointsLabel} point first`
          : full
            ? approvedStageFare === null
              ? "Fare not configured"
              : insufficientSeats
            ? "Not enough seats"
            : "Unavailable"
          : charter
            ? `Book charter · ${ksh(fare)}`
            : homePickup
              ? `Request address ride · from ${ksh(fare)}`
              : isPerRideVehicle(vehicleCategoryFromCabType(trip.vehicle?.cabType))
                ? `Book ride · ${ksh(fare)}`
              : `Reserve ${seats > 1 ? `${seats} seats` : "seat"} · ${ksh(fare)}`}
      </Button>
    </article>
  );
}

/**
 * The moving knob behind the active direction tab. Shares one layoutId so the
 * pill glides between triggers; while it moves it stretches 12% wide and
 * settles back (no bounce, ease-in-out, same duration as the layout move).
 */
function DirectionPill() {
  const stretch = useAnimationControls();
  return (
    <motion.span
      layoutId={LAYOUT_ID.directionPill}
      className="absolute inset-0 rounded-md bg-background shadow-sm"
      transition={{ layout: { duration: DURATION.move, ease: EASE_IN_OUT } }}
      animate={stretch}
      onLayoutAnimationStart={() => {
        void stretch.start({
          scaleX: [1, KNOB_STRETCH, 1],
          transition: { duration: DURATION.move, ease: EASE_IN_OUT },
        });
      }}
    />
  );
}

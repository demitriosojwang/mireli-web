"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { motion, AnimatePresence, useAnimationControls } from "framer-motion";
import { DURATION, EASE_IN_OUT, EASE_OUT, KNOB_STRETCH, LAYOUT_ID } from "@/lib/motion";
import { ACTIVE_BOOKING_STATUSES, INACTIVE_BOOKING_STATUSES } from "@/lib/state-machines";
import { SiteFooter, SiteHeader, SupportEmailLink } from "@/components/site-chrome";
import { AirportsFlow } from "@/components/app/airports-flow";
import { InstallPrompt } from "@/components/install-prompt";
import { BookingSheet, BookableTrip, BookingDraft } from "@/components/booking-sheet";
import { SgrBookingAction, SgrVehiclePicker, type SgrVehicleChoice } from "@/components/passenger/sgr-vehicle-picker";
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
import { getApprovedCabReadinessLabel, getBookingCatalogueView, hasPublishedCustomerPoints, shouldLoadTrainTimetable, type CatalogueStatus } from "@/lib/booking-catalogue";
import { fmtTime, ksh } from "@/lib/format";
import { calculateSharedFare, DEFAULT_BOOKING_FEE_AMOUNT } from "@/lib/pricing";
import { addNairobiDays, nairobiNowMinutes, nairobiWeekday } from "@/lib/nairobi-time";
import { calculateCharterFare, calculateStageCharterDriverFare } from "@/lib/charter-pricing";
import { calculateCharterVat } from "@/lib/charter-vat";
import { VEHICLE_CATEGORIES, VEHICLE_CATEGORY_LABELS, vehicleCategoryFromCabType, type VehicleCategory } from "@/lib/vehicle-types";
import { calculateVehicleBookingFee, getStageFareForVehicle, isPerRideVehicle } from "@/lib/vehicle-fares";
import { getBookingPaymentPreflight } from "@/lib/booking-payment-preflight";
import { MAX_STAGE_SEARCH_LENGTH, MIN_STAGE_SEARCH_LENGTH, isStageSearchReady } from "@/lib/stage-search";
import { PassengerPlaceLookup, type PassengerPlace } from "@/components/passenger/PassengerPlaceLookup";
import PickupMap, { type MapPoint, type RideMapSelection } from "@/components/passenger/PickupMap";
import { SgrMapCatalogue } from "@/components/passenger/sgr-map-catalogue";
import { nearestConfiguredStage, type OffstageStage } from "@/lib/offstage-quote-core";
import {
  DatePicker,
  DotBadge,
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
  ChevronDown,
  ChevronsUpDown,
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
const cabTimeFormat = new Intl.DateTimeFormat("en-KE", {
  timeZone: "Africa/Nairobi", hour: "2-digit", minute: "2-digit", hour12: false,
});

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
  const [unmappedStops, setUnmappedStops] = useState<PointSearchResult[]>([]);
  const [sgrMapRouteId, setSgrMapRouteId] = useState("");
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
  const [sgrMapExpanded, setSgrMapExpanded] = useState(false);
  const rideMapPanel = useRef<HTMLDivElement>(null);
  const planMapTrigger = useRef<HTMLButtonElement>(null);
  const selectionMapTrigger = useRef<HTMLButtonElement>(null);
  const [charter, setCharter] = useState(false);
  const [vehicleChoice, setVehicleChoice] = useState<{ key: string; optionId: string; category: VehicleCategory } | null>(null);
  const [preferredTripId, setPreferredTripId] = useState<string | null>(null);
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
  const vehicleSelectionKey = selectedPoint && queryKey ? `${queryKey}|${selectedPoint.route.id}|${selectedPoint.point.id}` : null;
  const selectedVehicleCategory = vehicleChoice?.key === vehicleSelectionKey ? vehicleChoice.category : null;
  const selectedVehicleOptionId = vehicleChoice?.key === vehicleSelectionKey ? vehicleChoice.optionId : null;
  const loading = Boolean(queryKey) && (isRefreshing || loadedQuery !== queryKey);

  const [draft, setDraft] = useState<BookingDraft | null>(null);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [payFor, setPayFor] = useState<BookingRow | null>(null);
  const paymentCheckInFlight = useRef<AbortController | null>(null);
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
    setCharter(false);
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
    api<{ stops: (MapPoint & PointSearchResult)[]; unmappedStops?: PointSearchResult[] }>("/api/route-map", {
      signal: controller.signal,
      timeoutMs: CATALOGUE_TIMEOUT_MS,
    })
      .then((response) => {
        setMapStops(response.stops ?? []);
        setUnmappedStops(response.unmappedStops ?? []);
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setMapStops([]);
          setUnmappedStops([]);
        }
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
        !trainKey || trip.train?.id !== trainKey || selectedPoint.route.id !== trip.routeId || loading || tripsStatus !== "ready" ||
        !trip.bookable || trip.seatsLeft < (charter ? trip.capacity : seats) || paymentCheckInFlight.current) return;
    if (homePickup && !sgrAddress) {
      setBookingStartError("Choose your pickup or drop-off location on the map first.");
      return;
    }
    if (homePickup && charter && !charterDestinationStage) {
      setBookingStartError("The destination could not be matched to a configured SGR fare. Choose a different pin or approved stage.");
      return;
    }
    const farePoint = homePickup && charter ? charterDestinationStage : selectedPoint.point;
    if (!farePoint) return;
    const quote = getTripFare(trip, seats, charter);
    if (!quote) {
      setBookingStartError("Pricing for this vehicle type is not configured at this stop yet.");
      return;
    }
    setBookingStartError(null);
    const controller = new AbortController();
    paymentCheckInFlight.current = controller;
    setCheckingPayment(true);
    try {
      let stkAvailable = false;
      try {
        const options = await api<{ methods?: string[] }>("/api/pay/options", {
          signal: controller.signal,
          timeoutMs: CATALOGUE_TIMEOUT_MS,
        });
        stkAvailable = Array.isArray(options.methods) && options.methods.includes("mpesa_stk");
      } catch {
        // Payment discovery must never stop a passenger from booking; the pay
        // sheet reports checkout availability after the seat is held.
        stkAvailable = false;
      }

      if (controller.signal.aborted) return;
      const total = quote.total + (homePickup && !charter ? selectedPoint.point.homeSurcharge * seats : 0);
      const creditBalanceValue = me?.creditBalance ?? 0;
      const creditBalance = Number.isSafeInteger(creditBalanceValue) ? creditBalanceValue : 0;
      const preflight = getBookingPaymentPreflight(total, creditBalance, stkAvailable);

      if (!preflight.canProceed) {
        setBookingStartError("We couldn’t prepare this booking. Please try again.");
        return;
      }

      setDraft({
        trip: { ...trip, stages: [{ ...farePoint, fare: quote.stageFare }] },
        stageId: farePoint.id,
        travelDate: date,
        seats,
        charter,
        vehicleCategory: selectedVehicleCategory,
        homePickup,
        homeAddress: homePickup ? sgrAddress?.address ?? "" : "",
        homeLocation: homePickup ? sgrAddress : null,
        useCredit: preflight.useCredit,
      });
      setSheetOpen(true);
    } finally {
      paymentCheckInFlight.current = null;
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
  const journeyStepDone = Boolean(selectedPoint && journeyCollapsed && trainKey);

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

  const routeTrips = useMemo(() => queryKey && loadedQuery === queryKey
    ? (trips ?? []).filter((trip) => trip.train?.id === trainKey && trip.routeId === selectedPoint?.route.id)
    : [], [trips, trainKey, loadedQuery, queryKey, selectedPoint]);
  const otherBookableRoutes = queryKey && queryKey === loadedQuery
    ? Array.from(new Map((trips ?? [])
      .filter((trip) => trip.bookable && trip.train?.id === trainKey && trip.routeId !== selectedPoint?.route.id)
      .map((trip) => [trip.routeId, { id: trip.routeId, name: trip.routeName }])).values())
    : [];

  // Use the published stage lookup and the selected trip's configured service fee.
  // Routed address charges are available during checkout.
  function getTripFare(trip: BookableTrip, quantity: number, wholeVehicle: boolean) {
    const stage = wholeVehicle ? pricingPoint : selectedPoint?.point;
    if (!stage) return null;
    const stageFare = getStageFareForVehicle({
      stageName: stage.name,
      cabType: trip.vehicle?.cabType,
      capacity: trip.capacity,
      fallbackFare: stage.fare,
    });
    if (stageFare === null) return null;
    const configuredFee = trip.platformFeeAmount ?? bookingFeeAmount;
    const platformFee = wholeVehicle && !homePickup
      ? configuredFee * trip.capacity
      : calculateVehicleBookingFee({
        cabType: trip.vehicle?.cabType,
        configuredPerSeatFee: configuredFee,
        seats: quantity,
        charter: wholeVehicle,
      });
    const baseFare = wholeVehicle
      ? homePickup
        ? calculateCharterFare(trip.capacity, stageFare)
        : calculateStageCharterDriverFare(trip.capacity, stageFare)
      : calculateSharedFare(stageFare, trip.capacity, quantity);
    const vat = wholeVehicle && homePickup ? calculateCharterVat(baseFare) : 0;
    const fareAddition = wholeVehicle && homePickup ? vat : platformFee;
    return { stageFare, baseFare, platformFee, vat, total: baseFare + fareAddition };
  }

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
  const addressStageEstimate = homePickup && !charter;
  const quotedTrips = new Map<string, { trip: BookableTrip; fare: number }[]>();
  for (const trip of routeTrips) {
    const category = vehicleCategoryFromCabType(trip.vehicle?.cabType);
    const wholeVehicle = charter && !isPerRideVehicle(category);
    if (!trip.bookable || trip.seatsLeft < (wholeVehicle ? trip.capacity : 1)) continue;
    const quote = getTripFare(trip, 1, wholeVehicle);
    if (!quote) continue;
    const id = vehicleOptionId(trip.vehicle?.cabType ?? "", trip.capacity);
    const options = quotedTrips.get(id) ?? [];
    options.push({ trip, fare: quote.total });
    quotedTrips.set(id, options);
  }

  const vehicleChoices: SgrVehicleChoice[] = vehicleOptions.map((option) => {
    const matches = quotedTrips.get(option.id) ?? [];
    const perRide = isPerRideVehicle(option.category);
    const fares = new Set(matches.map(({ fare }) => fare));
    return {
      ...option,
      fare: fares.size ? Math.min(...fares) : null,
      from: fares.size > 1,
      seatsLeft: matches.reduce((most, { trip }) => Math.max(most, perRide ? 1 : trip.seatsLeft), 0),
      unit: charter || perRide ? "ride" : "seat",
      singlePassenger: perRide,
    };
  });
  const selectedVehicle = vehicleChoices.find((choice) => choice.id === selectedVehicleOptionId);
  const visibleTrips = selectedVehicleOptionId ? quotedTrips.get(selectedVehicleOptionId) ?? [] : [];
  const perRide = selectedVehicleCategory !== null && isPerRideVehicle(selectedVehicleCategory);
  const seatCap = perRide || charter ? 1 : Math.max(1, Math.min(6, selectedVehicle?.seatsLeft ?? 0));
  const seats = Math.min(requestedSeats, seatCap);
  const eligibleTrips = visibleTrips
    .filter(({ trip }) => trip.seatsLeft >= seats)
    .sort((a, b) => a.fare - b.fare || a.trip.departureAt.localeCompare(b.trip.departureAt));
  const selectedTrip = eligibleTrips.find(({ trip }) => trip.id === preferredTripId)?.trip
    ?? eligibleTrips[0]?.trip;
  const farePreview = selectedTrip ? getTripFare(selectedTrip, seats, charter) : null;
  const showBookingAction = destinationType === "sgr" && bookingCatalogueView === "booking" &&
    journeyStepDone && Boolean(trainKey);
  const canContinue = Boolean(selectedTrip && tripsStatus === "ready" && !loading &&
    (!homePickup || (sgrAddress && (!charter || charterDestinationStage))));

  // A changed departure, quantity or address invalidates an in-flight review.
  useLayoutEffect(() => () => paymentCheckInFlight.current?.abort(), [
    showBookingAction, selectedTrip?.id, seats, charter, homePickup, sgrAddress,
  ]);

  function editJourney() {
    flushSync(() => {
      setJourneyCollapsed(false);
      setCharter(false);
      setHomePickup(false);
      setSgrAddress(null);
      setSgrAddressText("");
      setSgrPinPicking(false);
      setSgrMapExpanded(false);
    });
    pointPickerTrigger.current?.focus();
  }

  function checkTomorrow() {
    const tomorrow = todayStr(1);
    const train = timetable.find((candidate) => candidate.id === trainKey);
    const serviceDate = direction === "FROM_TERMINUS" && train
      ? addNairobiDays(tomorrow, -train.destDayOffset)
      : tomorrow;
    const sameTrainRuns = train?.serviceDays.includes(nairobiWeekday(serviceDate));
    setPickupMode("later");
    setDate(tomorrow);
    setTrainKey(sameTrainRuns ? trainKey : null);
    setJourneyCollapsed(Boolean(sameTrainRuns));
    setCharter(false);
    setHomePickup(false);
    setSgrPinPicking(false);
    setBookingStartError(null);
  }

  const selectSgrStop = useCallback((point: PointSearchResult) => {
    setBookingStartError(null);
    setSgrAddress(null);
    setSgrAddressText("");
    setSgrPinPicking(false);
    setSgrMapExpanded(false);
    setCharter(false);
    setHomePickup(false);
    setSgrMapRouteId(point.routeId);
    setSelectedPoint({ point, route: point.route, coast: coastOf(point.route.name) });
    setJourneyCollapsed(Boolean(trainKey));
    setPointPickerOpen(false);
  }, [trainKey]);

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
  const compactSgrBooking = !airportMode && bookingCatalogueView !== "closed";
  const visibleAirportMap = airportMode ? airportMap : null;
  const showMobileMap = sgrMapExpanded || sgrPinPicking;
  const activeSgrMap = !airportMode && showMobileMap;
  const sgrPrivatePin = homePickup ? sgrAddress : null;
  const sgrStages = useMemo(() => [
    ...mapStops.map((point) => ({ ...point, mapped: true })),
    ...unmappedStops.map((point) => ({ ...point, mapped: false })),
  ].sort((a, b) => a.route.name.localeCompare(b.route.name) || a.order - b.order), [mapStops, unmappedStops]);
  const mapRouteId = sgrStages.some((stage) => stage.routeId === sgrMapRouteId) ? sgrMapRouteId : "";
  const sgrMapPins = useMemo(() => {
    const pins = mapRouteId ? mapStops.filter((stop) => stop.routeId === mapRouteId) : mapStops;
    return sgrPrivatePin ? [...pins, sgrPrivatePin] : pins;
  }, [mapRouteId, mapStops, sgrPrivatePin]);
  const selectedSgrPin = sgrPrivatePin ?? sgrMapPins.find((stop) => stop.id === selectedPoint?.point.id);
  const routeStopForPin = homePickup && !charter ? selectedPoint?.point : null;
  const selectedSgrMapStop = routeStopForPin ?? selectedSgrPin;
  const unmappedStageName = unmappedStops.find((stop) =>
    stop.id === selectedPoint?.point.id && (!mapRouteId || stop.routeId === mapRouteId),
  )?.name;
  const selectMapStage = useCallback((id: string) => {
    const stage = sgrStages.find((point) => point.id === id);
    if (!stage) return;
    selectSgrStop(stage);
    setSgrMapExpanded(true);
  }, [selectSgrStop, sgrStages]);

  function openSgrMap() {
    flushSync(() => setSgrMapExpanded(true));
    rideMapPanel.current?.scrollIntoView({ block: "start" });
    rideMapPanel.current?.querySelector<HTMLElement>("[data-sgr-map-close]")?.focus({ preventScroll: true });
  }

  function closeSgrMap() {
    flushSync(() => {
      setSgrMapExpanded(false);
      setSgrPinPicking(false);
    });
    (journeyStepDone ? selectionMapTrigger : planMapTrigger).current?.focus();
  }

  const rideMap = (
    <PickupMap
      stops={airportMode ? visibleAirportMap?.stops : sgrMapPins}
      selectedStopId={airportMode ? visibleAirportMap?.selectedStopId : selectedSgrMapStop?.id}
      live={!airportMode}
      cabCount={eligibleDriverCount ?? 0}
      fitStops={airportMode ? Boolean(visibleAirportMap?.selectedStopId) : Boolean(selectedSgrMapStop)}
      fitOverview={!airportMode}
      stageLayout={!airportMode}
      unmappedStageName={airportMode ? undefined : unmappedStageName}
      onSelectStop={airportMode ? visibleAirportMap?.onSelectStop : selectMapStage}
      routeOrigin={visibleAirportMap?.routeOrigin}
      cabs={visibleAirportMap?.cabs}
      onPickCoordinate={airportMode
        ? visibleAirportMap?.onPickCoordinate
        : sgrPinPicking && homePickup ? pinSgrAddress : undefined}
      onRejectCoordinate={!airportMode && sgrPinPicking && homePickup && !charter
        ? () => setBookingStartError("Choose a point on the highlighted route. Shared hail locations must stay on this trip's route.")
        : undefined}
      pinMustFollowRoute={!airportMode && sgrPinPicking && homePickup && !charter}
      showOriginMarker={!airportMode}
      showDrivingDirections={!airportMode || Boolean(visibleAirportMap?.routeOrigin && visibleAirportMap?.selectedStopId)}
      reverse={airportMode ? visibleAirportMap?.reverse : direction === "TO_TERMINUS"}
      caption={airportMode ? "Airport transfer map" : "SGR ride map"}
      detail={airportMode
        ? visibleAirportMap?.detail ?? "Search for an airport."
        : sgrPinPicking ? charter ? "Tap the map to pin your charter destination." : "Tap the highlighted route to set your pickup or drop-off."
        : selectedSgrPin?.name ?? unmappedStageName ?? "Choose a stage"}
      heightClassName={airportMode
        ? "h-64 supports-[height:1svh]:h-[clamp(240px,42svh,420px)] lg:h-[min(62vh,540px)]"
        : "h-72 supports-[height:1svh]:h-[clamp(264px,43svh,400px)] lg:h-[min(62vh,540px)]"}
    />
  );

  return (
    <div className={cn("flex min-h-dvh flex-col", compactSgrBooking ? "bg-card" : "bg-background")}>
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

      <main data-sgr-vehicle-booking={showBookingAction || undefined} data-sgr-map-active={activeSgrMap || undefined} className="mx-auto w-full max-w-md flex-1 px-4 pt-4 pb-6 sm:max-w-2xl sm:px-6 lg:max-w-5xl">
        <div className="grid gap-y-4 lg:grid-cols-[minmax(0,1.1fr)_minmax(0,1fr)] lg:items-start lg:gap-x-7">
        <div
          id="ride-map-panel"
          ref={rideMapPanel}
          className={cn(
            "scroll-mt-20 lg:sticky lg:top-20 lg:col-start-1 lg:row-start-1 lg:row-span-2",
            compactSgrBooking && !showMobileMap && "hidden lg:block",
          )}
        >
          {airportMode ? rideMap : (
            <SgrMapCatalogue
              stages={sgrStages}
              routeId={mapRouteId}
              selectedStageId={selectedPoint?.point.id}
              onRouteChange={setSgrMapRouteId}
              onStageSelect={selectMapStage}
              onClose={compactSgrBooking ? closeSgrMap : undefined}
            >
              {rideMap}
            </SgrMapCatalogue>
          )}
        </div>
        <div className="relative z-10 -mt-3 min-w-0 space-y-4 rounded-t-2xl bg-card px-2 pt-4 lg:col-start-2 lg:row-start-1 lg:mt-0 lg:rounded-xl lg:px-4 lg:pb-4">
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
            {bookingCatalogueView === "booking" && selectedPoint && journeyStepDone && (
              <div className="flex items-center justify-between gap-2 border-b pb-2" aria-label="Selected journey">
                <div className="min-w-0">
                  <p className="break-words text-sm font-semibold leading-tight">
                    {direction === "FROM_TERMINUS"
                      ? `Mombasa Terminus → ${selectedPoint.point.name}`
                      : `${selectedPoint.point.name} → Mombasa Terminus`}
                  </p>
                  <p className="mt-1 text-xs text-muted-foreground">
                    {fmtDateShort(date)}{selectedTrain ? ` · ${selectedTrain.name} · ${selectedTrain.time}` : ""}
                  </p>
                </div>
                <div className="flex shrink-0 items-center">
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    aria-controls="ride-map-panel"
                    aria-expanded={showMobileMap}
                    className="min-h-11 px-2 text-primary lg:hidden"
                    disabled={sgrPinPicking}
                    ref={selectionMapTrigger}
                    onClick={openSgrMap}
                  >
                    Map
                  </Button>
                  <Button type="button" size="sm" variant="ghost" className="min-h-11 px-2 text-primary" onClick={editJourney}>
                    Edit
                  </Button>
                </div>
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
            <div className="flex items-start justify-between gap-2 border-b pb-3">
              <div className="min-w-0">
                <h1 className="text-xl font-semibold tracking-tight">Plan your SGR ride</h1>
                <p className="mt-1 text-sm text-muted-foreground">Choose a train and stop to see vehicles and fares.</p>
              </div>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                aria-controls="ride-map-panel"
                aria-expanded={showMobileMap}
                className="min-h-11 shrink-0 px-2 text-primary lg:hidden"
                ref={planMapTrigger}
                onClick={openSgrMap}
              >
                Map
              </Button>
            </div>
            {/* Pickup mode: now vs. schedule later */}
            <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Pickup timing">
              <button
                type="button"
                role="radio"
                aria-checked={pickupMode === "now"}
                onClick={() => { setPickupMode("now"); setBookingStartError(null); }}
                className={cn(
                  "flex min-h-[3.25rem] items-center gap-2 rounded-xl border px-2.5 py-2 text-left transition-colors motion-reduce:transition-none",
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
                  "flex min-h-[3.25rem] items-center gap-2 rounded-xl border px-2.5 py-2 text-left transition-colors motion-reduce:transition-none",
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

            {bookingCatalogueView === "booking" && selectedPoint && trainKey && !journeyStepDone && (
              <Button type="button" className="min-h-11 w-full" onClick={() => setJourneyCollapsed(true)}>See vehicle options</Button>
            )}

            {bookingCatalogueView === "booking" && selectedPoint && (journeyStepDone || !trainKey) && (
              <SgrVehiclePicker
                choices={vehicleChoices}
                selectedId={selectedVehicleOptionId}
                status={!trainKey ? "departure" : loading ? "loading" : tripsStatus === "error" ? "error" : "ready"}
                estimate={addressStageEstimate}
                onEdit={editJourney}
                onRefresh={refreshTrips}
                onTomorrow={date === today ? checkTomorrow : undefined}
                otherRoutes={otherBookableRoutes}
                onOtherRoute={(routeName) => {
                  editJourney();
                  setPointSearch(routeName.slice(0, MAX_STAGE_SEARCH_LENGTH));
                  setPointMatches([]);
                  setPointSearchStatus("loading");
                  setPointSearchHasMore(false);
                  setPointPickerOpen(true);
                }}
                onSelect={({ id, category }) => {
                  if (!vehicleSelectionKey) return;
                  setVehicleChoice({ key: vehicleSelectionKey, optionId: id, category });
                  setPreferredTripId(null);
                  setBookingStartError(null);
                  if (isPerRideVehicle(category) && charter) {
                    setCharter(false);
                    setHomePickup(false);
                    setSgrAddress(null);
                    setSgrAddressText("");
                    setSgrPinPicking(false);
                  }
                }}
              />
            )}

            {/* Ride type and door service: compact choices with explicit states. */}
            {bookingCatalogueView === "booking" && selectedPoint && journeyStepDone && selectedVehicleCategory && <section className="space-y-2.5" aria-labelledby="ride-options-title">
              <h2 id="ride-options-title" className="text-sm font-semibold">Ride preferences</h2>
              {!perRide && <div className={cn("grid gap-2", isPerRideVehicle(selectedVehicleCategory) ? "grid-cols-1" : "grid-cols-2")}>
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
                      <span className="block text-sm font-medium">Private charter</span>
                      <span className="block text-[11px] text-muted-foreground">Whole vehicle</span>
                    </span>
                  </span>
                </button>}
              </div>}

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
                      <HomeIcon className="h-3.5 w-3.5 shrink-0 text-primary" /> At a desired location
                    </span>
                    <span className="mt-0.5 block text-[10px] leading-snug text-muted-foreground">
                      {!selectedPoint
                        ? "Choose a designated stage first"
                        : charter
                          ? "Premium charter · destination price"
                          : offstageQuoteRouteIds.includes(selectedPoint.route.id)
                            ? "Shared ride · price uses the location you enter"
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
                        flushSync(() => setSgrPinPicking((picking) => !picking));
                        if (!sgrPinPicking) rideMapPanel.current?.scrollIntoView({ block: "start" });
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
                {homePickup && !charter && (
                  <div className="space-y-2 rounded-xl border bg-card p-3">
                    <p className="text-xs font-semibold">
                      Choose your {direction === "FROM_TERMINUS" ? "drop-off" : "pickup"} on the route
                    </p>
                    <Button
                      type="button"
                      variant={sgrPinPicking ? "default" : "outline"}
                      className="min-h-11 rounded-full"
                      onClick={() => {
                        setBookingStartError(null);
                        flushSync(() => setSgrPinPicking((picking) => !picking));
                        if (!sgrPinPicking) rideMapPanel.current?.scrollIntoView({ block: "start" });
                      }}
                    >
                      <MapPin className="size-4" aria-hidden />
                      {sgrPinPicking
                        ? "Tap the highlighted route"
                        : sgrAddress
                          ? "Change location on route"
                          : `Pin ${direction === "FROM_TERMINUS" ? "drop-off" : "pickup"} on route`}
                    </Button>
                    <p role="status" className="text-[11px] leading-relaxed text-muted-foreground">
                      {sgrPinPicking
                        ? "The route is loading. Choose a point along the highlighted line; locations away from it are rejected."
                        : sgrAddress
                          ? "Location selected on the route. The fare is calculated from the nearest approved stage and the road distance to this pin."
                          : "Shared hail locations must follow this trip's route. The app calculates the extra distance from the nearest approved stage."}
                    </p>
                  </div>
                )}
              </fieldset>

            </section>}

            {showBookingAction && selectedVehicle && (
              <section aria-label="Passenger and fare details" className="space-y-3">
                {!perRide && !charter && selectedVehicle.fare !== null && (
                  <div className="flex flex-wrap items-center justify-between gap-2 border-y py-2">
                    <div>
                      <p className="text-sm font-semibold">Passengers</p>
                      <p className="text-xs text-muted-foreground">Up to {seatCap} bookable {seatCap === 1 ? "seat" : "seats"}</p>
                    </div>
                    <SeatStepper value={seats} onChange={setSeats} min={1} max={seatCap} />
                    {me?.passenger?.isGuest && seats > 1 && (
                      <p className="w-full text-xs text-muted-foreground">Sign in to reserve more than one seat.</p>
                    )}
                  </div>
                )}

                {selectedTrip && eligibleTrips.length > 1 && (
                  <label className="grid gap-1 text-sm font-medium" htmlFor="sgr-cab-departure">
                    Cab departure
                    <select
                      id="sgr-cab-departure"
                      value={selectedTrip.id}
                      onChange={(event) => setPreferredTripId(event.target.value)}
                      className="min-h-11 w-full rounded-lg border bg-card px-2 text-sm"
                    >
                      {eligibleTrips.map(({ trip }) => {
                        const fare = getTripFare(trip, seats, charter);
                        const time = cabTimeFormat.format(new Date(trip.departureAt));
                        return <option key={trip.id} value={trip.id}>{time} · {charter || perRide ? "Private ride" : `${trip.seatsLeft} left`} · {addressStageEstimate ? "Address quote" : ksh(fare?.total)}</option>;
                      })}
                    </select>
                  </label>
                )}
                {selectedTrip && eligibleTrips.length === 1 && (
                  <p className="text-sm text-muted-foreground">
                    Cab departs at {cabTimeFormat.format(new Date(selectedTrip.departureAt))}
                    {direction === "TO_TERMINUS" && ` · arrives at terminus ${cabTimeFormat.format(new Date(selectedTrip.terminusAt))}`}
                  </p>
                )}

                {farePreview && (
                  <div className="flex items-center justify-between gap-3 border-y py-2 text-sm">
                    <span className="font-medium">{addressStageEstimate ? "Amount due" : "Amount to pay"}</span>
                    <span className="font-bold tabular-nums text-primary">
                      {addressStageEstimate ? "Quoted before payment" : ksh(farePreview.total)}
                    </span>
                  </div>
                )}

                {homePickup && charter && !sgrAddress && <p className="text-sm text-muted-foreground">Choose your exact destination to continue.</p>}
              </section>
            )}
            {showBookingAction && bookingStartError && (
              <p className="border-l-2 border-destructive pl-3 text-sm text-destructive" role="alert">{bookingStartError}</p>
            )}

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
      {!showBookingAction && !activeSgrMap && <InstallPrompt />}
      {showBookingAction && !sheetOpen && !payFor && (
        <SgrBookingAction
          summary={selectedVehicle && farePreview
            ? addressStageEstimate
              ? `${selectedVehicle.cabType} · exact address price shown before payment`
              : `${selectedVehicle.cabType} · ${charter || perRide ? "Private ride" : `${seats} ${seats === 1 ? "seat" : "seats"}`}`
            : "Choose an available vehicle"}
          total={canContinue && !addressStageEstimate ? farePreview?.total ?? null : null}
          estimate={addressStageEstimate}
          busy={checkingPayment}
          disabled={!canContinue}
          onContinue={() => { if (selectedTrip && canContinue) void openBooking(selectedTrip); }}
        />
      )}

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

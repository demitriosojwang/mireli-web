"use client";

import { PASSENGER_TERMINUS } from "@/lib/passenger-terminus";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, LocateFixed, ScanLine } from "lucide-react";
import { useMapInsets } from "./MapWorkspace";
import { api } from "@/lib/client";
import { MAP_STYLE_URL } from "@/lib/map-proxy";
import { isOnOffstageRoute } from "@/lib/offstage-quote-core";

export type MapPoint = {
  id: string;
  name: string;
  lat: number;
  lng: number;
};

export type MapCab = {
  id: string;
  lat: number;
  lng: number;
  label?: string;
};

export type RideMapSelection = {
  stops: MapPoint[];
  selectedStopId: string | null;
  onSelectStop?: (id: string) => void;
  cabs?: MapCab[];
  onPickCoordinate?: (location: { lat: number; lng: number }) => void;
  onCancelPick?: () => void;
  onRejectCoordinate?: () => void;
  detail: string;
  journey?: {
    pickup: string;
    dropoff: string;
    status?: string;
    etaSeconds?: number | null;
    driver?: { name: string; plate: string; phone: string | null } | null;
    onExit?: () => void;
  };
  reverse?: boolean;
  routeOrigin?: MapPoint;
};

type PickupMapProps = {
  origin?: MapPoint;
  /** Where the map opens when no endpoint has been chosen yet (defaults to origin). */
  initialCentre?: { lat: number; lng: number };
  stops?: MapPoint[];
  cabs?: MapCab[];
  selectedStopId?: string | null;
  onSelectStop?: (id: string) => void;
  caption?: string;
  onPickCoordinate?: (location: { lat: number; lng: number }) => void;
  onRejectCoordinate?: () => void;
  pinMustFollowRoute?: boolean;
  detail?: string;
  showLocation?: boolean;
  /** Frame the selected stop and its route origin. */
  fitStops?: boolean;
  /** Frame the visible stage network while no stop is selected. */
  fitOverview?: boolean;
  stageLayout?: boolean;
  showEndpointLabels?: boolean;
  unmappedStageName?: string;
  reverse?: boolean;
  routeOrigin?: MapPoint;
  showOriginMarker?: boolean;
  showDrivingDirections?: boolean;
  autoRoute?: boolean;
  plannedRouteOnly?: boolean;
};

/** Shared empty defaults: a fresh `[]` literal per render would retrigger the map effect. */
const EMPTY_STOPS: MapPoint[] = [];
const EMPTY_CABS: MapCab[] = [];

/**
 * Passenger-side map. It runs on the same MapLibre engine and OpenFreeMap style
 * as the driver app so both products look and behave like one service.
 *
 * The map is loaded only once it is close to the viewport, so it never competes
 * with the booking controls for first paint. Location is requested only after
 * the passenger asks for it.
 */
export default function PickupMap({
  origin = PASSENGER_TERMINUS,
  initialCentre,
  stops = EMPTY_STOPS,
  cabs = EMPTY_CABS,
  selectedStopId = null,
  onSelectStop,
  onPickCoordinate,
  onRejectCoordinate,
  pinMustFollowRoute = false,
  caption = "Your pickup area",
  detail = "Mombasa Terminus · Miritini",
  showLocation = true,
  fitStops = false,
  fitOverview = false,
  stageLayout = false,
  showEndpointLabels = false,
  unmappedStageName,
  reverse = false,
  routeOrigin,
  showOriginMarker = true,
  showDrivingDirections = true,
  autoRoute = false,
  plannedRouteOnly = false,
}: PickupMapProps) {
  const { top, right, bottom, left, canFit } = useMapInsets();
  const initialCentreRef = useRef(initialCentre);
  const cameraManual = useRef(false);
  const [cameraReset, setCameraReset] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<import("maplibre-gl").Map | null>(null);
  const maplibreRef = useRef<typeof import("maplibre-gl") | null>(null);
  const cabMarkerRef = useRef<import("maplibre-gl").Marker | null>(null);
  const originMarkerRef = useRef<import("maplibre-gl").Marker | null>(null);
  const locationCentered = useRef<[number, number] | null>(null);
  const locationMarkerRef = useRef<import("maplibre-gl").Marker | null>(null);
  const stopSelectionRef = useRef(onSelectStop);
  const coordinateSelectionRef = useRef(onPickCoordinate);
  const rejectCoordinateRef = useRef(onRejectCoordinate);
  const pinMustFollowRouteRef = useRef(pinMustFollowRoute);
  const routePointsRef = useRef<[number, number][] | null>(null);
  const stopMarkersRef = useRef<Map<string, import("maplibre-gl").Marker>>(new Map());
  const [nearViewport, setNearViewport] = useState(() => typeof IntersectionObserver === "undefined");
  const mapReadyRef = useRef(false);
  const [mapReady, setMapReady] = useState(0);
  const [mapAttempt, setMapAttempt] = useState(0);
  const [mapState, setMapState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [locationState, setLocationState] = useState<"idle" | "locating" | "found" | "denied" | "unavailable">("idle");
  const [locationAccuracy, setLocationAccuracy] = useState<number>();
  const [location, setLocation] = useState<[number, number] | null>(null);
  const endpoint = stops.find((stop) => stop.id === selectedStopId);
  const routeAnchor = routeOrigin ?? origin;
  const start = reverse ? endpoint : routeAnchor;
  const end = reverse ? routeAnchor : endpoint;
  const routeKey = showDrivingDirections && start && end ? `${start.lat},${start.lng}:${end.lat},${end.lng}` : "";
  const [preview, setPreview] = useState<{ key: string; points?: [number, number][]; km?: number; minutes?: number; error?: string } | null>(null);
  const [pendingRoute, setPendingRoute] = useState("");
  const routeRequest = useRef<AbortController | null>(null);
  const activePreview = preview?.key === routeKey ? preview : null;
  useEffect(() => () => routeRequest.current?.abort(), [routeKey]);

  const startLat = start?.lat;
  const startLng = start?.lng;
  const endLat = end?.lat;
  const endLng = end?.lng;
  const routeCache = useRef(new Map<string, { points: [number, number][]; km: number; minutes: number }>());
  const previewRoute = useCallback(async () => {
    if (!routeKey || startLat === undefined || startLng === undefined || endLat === undefined || endLng === undefined) return;
    const cached = routeCache.current.get(routeKey);
    if (cached) {
      setPreview({ ...cached, key: routeKey });
      return;
    }
    routeRequest.current?.abort();
    const controller = new AbortController();
    routeRequest.current = controller;
    setPendingRoute(routeKey);
    try {
      const result = await api<{ points: [number, number][]; distanceMeters: number; durationSeconds: number }>("/api/ride-map", {
        body: { action: "route", origin: { latitude: startLat, longitude: startLng }, destination: { latitude: endLat, longitude: endLng } },
        signal: controller.signal,
        timeoutMs: 15_000,
      });
      if (controller.signal.aborted) return;
      if (result.points.length < 2) throw new Error("Driving route unavailable for these stops.");
      const entry = {
        points: result.points,
        km: Math.round(result.distanceMeters / 100) / 10,
        minutes: Math.max(1, Math.round(result.durationSeconds / 60)),
      };
      if (routeCache.current.size >= 24) routeCache.current.clear();
      routeCache.current.set(routeKey, entry);
      setPreview({ key: routeKey, ...entry });
    } catch (error) {
      if (!controller.signal.aborted) setPreview({ key: routeKey, error: error instanceof Error ? error.message : "Could not load the driving route." });
    } finally {
      if (routeRequest.current === controller) setPendingRoute("");
    }
  }, [routeKey, startLat, startLng, endLat, endLng]);

  useEffect(() => {
    if (!autoRoute || !routeKey || mapState !== "ready") return;
    const timer = window.setTimeout(() => void previewRoute(), 650);
    return () => window.clearTimeout(timer);
  }, [autoRoute, routeKey, mapState, previewRoute]);

  useEffect(() => {
    if (!onPickCoordinate || !pinMustFollowRoute || mapState !== "ready" || !routeKey || activePreview || pendingRoute === routeKey) return;
    const request = window.setTimeout(() => { void previewRoute(); }, 0);
    return () => window.clearTimeout(request);
  }, [activePreview, mapState, onPickCoordinate, pendingRoute, pinMustFollowRoute, previewRoute, routeKey]);

  useEffect(() => {
    cameraManual.current = false;
  }, [routeKey, selectedStopId, fitOverview]);

  useEffect(() => {
    const node = containerRef.current;
    if (!node) return;
    if (typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNearViewport(true);
          observer.disconnect();
        }
      },
      { rootMargin: "240px" },
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!nearViewport) return;
    const container = containerRef.current;
    if (!container) return;

    let disposed = false;
    let resizeObserver: ResizeObserver | null = null;
    let resizeCheck: (() => void) | null = null;
    let loadTimeout: number | undefined;
    const markers: import("maplibre-gl").Marker[] = [];

    const start = async () => {
      setMapState("loading");
      try {
        const maplibregl = await import("maplibre-gl");
        if (disposed || !containerRef.current) return;
        maplibreRef.current = maplibregl;
        // Vector tiles are parsed in a web worker. The bundler cannot emit
        // that worker, so it is published in `public/` at build time.
        maplibregl.setWorkerUrl("/maplibre-gl-worker.mjs");

        const centre = initialCentreRef.current ?? { lat: origin.lat, lng: origin.lng };
        const map = new maplibregl.Map({
          container: containerRef.current,
          style: process.env.NEXT_PUBLIC_MIRELI_MAP_STYLE_URL || MAP_STYLE_URL,
          center: [centre.lng, centre.lat],
          zoom: 12.4,
          scrollZoom: false,
          attributionControl: { compact: true },
        });
        mapRef.current = map;
        map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
        map.on("movestart", (event) => {
          if (event.originalEvent) cameraManual.current = true;
        });
        map.on("click", ({ lngLat }) => {
          const location = { lat: lngLat.lat, lng: lngLat.lng };
          if (pinMustFollowRouteRef.current) {
            const route = routePointsRef.current;
            if (!route || !isOnOffstageRoute({ latitude: location.lat, longitude: location.lng }, route)) {
              rejectCoordinateRef.current?.();
              return;
            }
          }
          coordinateSelectionRef.current?.(location);
        });
        // The container can be laid out before the map measures it (iOS Safari
        // resizes mid-load); a late ResizeObserver-driven check keeps the canvas
        // from spilling over the footer controls.
        resizeCheck = () => {
          if (!disposed) map.resize();
        };
        resizeCheck();
        resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resizeCheck);
        resizeObserver?.observe(containerRef.current);
        window.addEventListener("resize", resizeCheck);
        window.visualViewport?.addEventListener("resize", resizeCheck);

        loadTimeout = window.setTimeout(() => {
          if (!disposed && !mapReadyRef.current) setMapState("error");
        }, 10_000);
        map.on("load", () => {
          if (disposed) return;
          window.clearTimeout(loadTimeout);
          const originElement = document.createElement("div");
          originElement.className = "mireli-map-marker mireli-map-marker--origin";
          originElement.setAttribute("aria-hidden", "true");
          originMarkerRef.current = new maplibregl.Marker({ element: originElement })
            .setLngLat([origin.lng, origin.lat])
            .setPopup(new maplibregl.Popup({ offset: 12 }).setText(origin.name))
            .addTo(map);
          markers.push(originMarkerRef.current);

          setMapState("ready");
          mapReadyRef.current = true;
          setMapReady((ready) => ready + 1);

        });

      } catch {
        if (!disposed) setMapState("error");
      }
    };

    void start();

    return () => {
      disposed = true;
      window.clearTimeout(loadTimeout);
      resizeObserver?.disconnect();
      if (resizeCheck) {
        window.removeEventListener("resize", resizeCheck);
        window.visualViewport?.removeEventListener("resize", resizeCheck);
      }
      for (const marker of markers) marker.remove();
      cabMarkerRef.current?.remove();
      cabMarkerRef.current = null;
      for (const stopMarker of stopMarkersRef.current.values()) stopMarker.remove();
      stopMarkersRef.current.clear();
      mapReadyRef.current = false;
      locationMarkerRef.current?.remove();
      locationMarkerRef.current = null;
      mapRef.current?.remove();
      mapRef.current = null;
    };
  }, [nearViewport, origin.id, origin.name, origin.lat, origin.lng, mapAttempt]);

  const cab = cabs[0];
  useEffect(() => {
    const map = mapRef.current;
    const maplibre = maplibreRef.current;
    if (!map || !maplibre || !mapReady || !mapReadyRef.current) return;
    if (!cab) {
      cabMarkerRef.current?.remove();
      cabMarkerRef.current = null;
      return;
    }
    const previous = cabMarkerRef.current;
    if (!previous || previous.getElement().dataset.airportDriver !== cab.id) {
      previous?.remove();
      const element = document.createElement("div");
      element.dataset.airportDriver = cab.id;
      element.className = "h-10 w-6 bg-[url('/markers/live-cab.svg')] bg-contain bg-center bg-no-repeat drop-shadow-md";
      element.setAttribute("aria-hidden", "true");
      cabMarkerRef.current = new maplibre.Marker({ element, rotationAlignment: "map" }).setLngLat([cab.lng, cab.lat])
        .setPopup(new maplibre.Popup({ offset: 12 }).setText(cab.label ?? "Assigned driver")).addTo(map);
      return;
    }
    const from = previous.getLngLat();
    const travelled = Math.hypot(cab.lat - from.lat, cab.lng - from.lng);
    if (travelled === 0) return;
    if (travelled < .05) {
      previous.setRotation(Math.atan2((cab.lng - from.lng) * Math.cos(cab.lat * Math.PI / 180), cab.lat - from.lat) * 180 / Math.PI);
    }
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches || travelled >= .05) {
      previous.setLngLat([cab.lng, cab.lat]);
      return;
    }
    const started = performance.now();
    let frame = requestAnimationFrame(function glide(now) {
      const fraction = Math.min(1, (now - started) / 900);
      previous.setLngLat([from.lng + (cab.lng - from.lng) * fraction, from.lat + (cab.lat - from.lat) * fraction]);
      if (fraction < 1) frame = requestAnimationFrame(glide);
    });
    return () => cancelAnimationFrame(frame);
  }, [cab, mapReady]);

  useEffect(() => {
    const marker = originMarkerRef.current;
    if (!marker || !mapReady || !maplibreRef.current) return;
    marker.setLngLat([routeAnchor.lng, routeAnchor.lat])
      .setPopup(new maplibreRef.current.Popup({ offset: 12 }).setText(routeAnchor.name));
    const element = marker.getElement();
    element.classList.toggle("mireli-map-marker--dropoff", reverse);
    element.classList.toggle("mireli-map-marker--pickup", !reverse);
    if (showEndpointLabels && fitStops) element.dataset.endpointLabel = reverse ? "Drop-off" : "Pickup";
    else delete element.dataset.endpointLabel;
  }, [mapReady, reverse, showEndpointLabels, fitStops, routeAnchor.lng, routeAnchor.lat, routeAnchor.name]);

  useEffect(() => {
    coordinateSelectionRef.current = onPickCoordinate;
    rejectCoordinateRef.current = onRejectCoordinate;
    pinMustFollowRouteRef.current = pinMustFollowRoute;
  }, [onPickCoordinate, onRejectCoordinate, pinMustFollowRoute]);
  useEffect(() => { stopSelectionRef.current = onSelectStop; }, [onSelectStop]);

  // Stop markers are synced in place. The map itself is created once, so the
  // stops that arrive after the first paint do not trigger a second basemap
  // load (which used to double the time to a visible map).
  useEffect(() => {
    const map = mapRef.current;
    const maplibregl = maplibreRef.current;
    if (!map || !maplibregl || !mapReadyRef.current) return;

    const existing = stopMarkersRef.current;
    const wanted = new Set(stops.map((stop) => stop.id));

    for (const [id, marker] of Array.from(existing)) {
      if (!wanted.has(id)) {
        marker.remove();
        existing.delete(id);
      }
    }

    for (const stop of stops) {
      const selected = stop.id === selectedStopId;
      let marker = existing.get(stop.id);
      const interactive = !!onSelectStop;
      if (!marker || (marker.getElement() instanceof HTMLButtonElement) !== interactive) {
        marker?.remove();
        const element = onSelectStop ? document.createElement("button") : document.createElement("div");
        marker = new maplibregl.Marker({ element }).setLngLat([stop.lng, stop.lat]);
        if (element instanceof HTMLButtonElement && onSelectStop) {
          element.type = "button";
          element.addEventListener("click", (event) => {
            if (!stopSelectionRef.current) return;
            event.stopPropagation();
            stopSelectionRef.current(stop.id);
          });
        } else {
          element.setAttribute("aria-hidden", "true");
          marker.setPopup(new maplibregl.Popup({ offset: 12 }).setText(stop.name));
        }
        marker.addTo(map);
        existing.set(stop.id, marker);
      }
      marker.setLngLat([stop.lng, stop.lat]);
      const element = marker.getElement();
      // MapLibre owns the positioning and anchor classes on this element.
      const airport = interactive && /^[A-Z]{3}$/.test(stop.id);
      element.classList.add("mireli-map-marker", "mireli-map-marker--stop");
      element.classList.toggle("mireli-map-marker--selected", selected);
      element.classList.toggle("mireli-map-marker--pickup", selected && reverse);
      element.classList.toggle("mireli-map-marker--dropoff", selected && !reverse);
      element.classList.toggle("mireli-map-marker--interactive", interactive);
      element.classList.toggle("mireli-map-marker--stage", stageLayout);
      element.classList.toggle("mireli-map-marker--airport", airport);
      const role = showEndpointLabels && selected ? reverse ? "Pickup" : "Drop-off" : "";
      if (role) element.dataset.endpointLabel = role;
      else delete element.dataset.endpointLabel;
      if (onSelectStop) {
        element.setAttribute("aria-label", role ? `${stop.name}, ${role.toLowerCase()}` : stop.name);
        element.setAttribute("aria-pressed", String(selected));
        if (stageLayout) {
          element.dataset.stageName = stop.name;
          element.title = stop.name;
        }
        element.textContent = airport ? stop.id : "";
      }
    }

  }, [stops, selectedStopId, mapReady, onSelectStop, stageLayout, reverse, showEndpointLabels]);

  const routePoints = activePreview?.points;
  const focusLat = fitStops ? endpoint?.lat : undefined;
  const focusLng = fitStops ? endpoint?.lng : undefined;
  const overviewStops = fitOverview && !endpoint ? stops : EMPTY_STOPS;
  const cabLat = cab?.lat;
  const cabLng = cab?.lng;
  useEffect(() => {
    const map = mapRef.current;
    const maplibregl = maplibreRef.current;
    if (!map || !maplibregl || !mapReadyRef.current || !canFit || cameraManual.current) return;
    const bounds = new maplibregl.LngLatBounds();
    if (focusLat !== undefined && focusLng !== undefined) {
      bounds.extend([focusLng, focusLat]);
      if (cabLng !== undefined && cabLat !== undefined) bounds.extend([cabLng, cabLat]);
    } else {
      for (const stop of overviewStops) bounds.extend([stop.lng, stop.lat]);
    }
    for (const point of routePoints ?? []) bounds.extend(point);
    if (bounds.isEmpty()) return;
    if (showDrivingDirections) bounds.extend([routeAnchor.lng, routeAnchor.lat]);
    const timer = window.setTimeout(() => {
      if (cameraManual.current) return;
      map.fitBounds(bounds, {
        padding: { top: top + 36, left: left + 26, right: right + 58, bottom: bottom + (routePoints ? 63 : 28) },
        maxZoom: routePoints ? 15 : 13,
        duration: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 380,
      });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [focusLat, focusLng, mapReady, overviewStops, routeAnchor.lng, routeAnchor.lat, showDrivingDirections, cabLat, cabLng, routePoints, top, right, bottom, left, canFit, cameraReset]);


  useEffect(() => { routePointsRef.current = routePoints ?? null; }, [routePoints]);
  useEffect(() => {
    const map = mapRef.current;
    const maplibregl = maplibreRef.current;
    if (!map || !maplibregl || !mapReadyRef.current || !mapReady || !routePoints?.length) return;
    const routeLayer = "mireli-road-route";
    map.addSource(routeLayer, { type: "geojson", data: {
      type: "Feature",
      properties: {},
      geometry: { type: "LineString", coordinates: routePoints },
    } });
    map.addLayer({
      id: routeLayer + "-outline", type: "line", source: routeLayer,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#ffffff", "line-width": 9 },
    });
    map.addLayer({
      id: routeLayer, type: "line", source: routeLayer,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#0b6b5f", "line-width": 5 },
    });
    return () => {
      if (mapRef.current !== map) return;
      if (map.getLayer(routeLayer)) map.removeLayer(routeLayer);
      if (map.getLayer(routeLayer + "-outline")) map.removeLayer(routeLayer + "-outline");
      if (map.getSource(routeLayer)) map.removeSource(routeLayer);
    };
  }, [mapReady, routePoints]);

  useEffect(() => {
    const map = mapRef.current;
    const maplibre = maplibreRef.current;
    if (!map || !maplibre || !mapReadyRef.current || !location) return;
    const element = document.createElement("div");
    element.className = "mireli-map-marker mireli-map-marker--me";
    element.setAttribute("aria-hidden", "true");
    locationMarkerRef.current?.remove();
    locationMarkerRef.current = new maplibre.Marker({ element }).setLngLat(location).addTo(map);
    if (canFit && locationCentered.current !== location) {
      locationCentered.current = location;
      cameraManual.current = true;
      map.easeTo({ center: location, offset: [(left - right) / 2, (top - bottom) / 2], duration: 500 });
    }
  }, [location, mapReady, top, right, bottom, left, canFit]);

  const requestLocation = useCallback(() => {
    if (!navigator.geolocation) {
      setLocationState("unavailable");
      return;
    }
    setLocationState("locating");
    navigator.geolocation.getCurrentPosition(
      position => {
        setLocationAccuracy(position.coords.accuracy);
        setLocation([position.coords.longitude, position.coords.latitude]);
        setLocationState("found");
      },
      error => setLocationState(error.code === 1 ? "denied" : "unavailable"),
      // High accuracy is the point: the driver needs the passenger's real
      // roadside position, not a cell-tower estimate. No cached fixes.
      { enableHighAccuracy: true, timeout: 15000, maximumAge: 0 },
    );
  }, []);

  const directions = showDrivingDirections && start && end ? new URLSearchParams({
    api: "1",
    travelmode: "driving",
    origin: `${start.lat},${start.lng}`,
    destination: `${end.lat},${end.lng}`,
  }) : null;
  const locationFeedback =
    locationState === "denied" ? "Allow location in your browser settings, then retry." :
    locationState === "unavailable" ? "Could not get your location. You can still choose a stop." :
    locationState === "found" ? (locationAccuracy && locationAccuracy > 100 ? `Approximate location · ±${Math.round(locationAccuracy)} m` : "Your location is on the map.") : "";
  const locationAction = locationState === "locating" ? "Finding location…" : locationState === "idle" ? "Use my location" : "Retry location";
  const routeStatus = activePreview?.error ?? (routePoints
    ? plannedRouteOnly ? `Planned route · ${activePreview?.km} km` : `${activePreview?.km} km · About ${activePreview?.minutes} min`
    : "");
  const mapsHref = directions ? `https://www.google.com/maps/dir/?${directions}` : undefined;

  return (
    <section id="passenger-ride-map" className="size-full" aria-label={caption}>
      <div className="relative size-full bg-muted">
        <div
          ref={containerRef}
          className={`relative size-full overflow-hidden${showOriginMarker ? "" : " [&_.mireli-map-marker--origin]:hidden"}${onPickCoordinate ? " [&_.maplibregl-canvas]:cursor-crosshair" : ""}`}
          role={onSelectStop ? "region" : "img"}
          aria-label={`${caption}. ${detail}.`}
        />
        {mapState !== "ready" && (
          <div className="journey-map-message pointer-events-none absolute grid place-items-center px-4 text-center">
            <div className="rounded-xl bg-card/95 px-4 py-3 shadow-sm">
              <p className="text-xs font-medium text-foreground" role="status">
                {mapState === "error" ? "Map unavailable" : "Loading map…"}
              </p>
              {mapState === "error" && (
                <button type="button" onClick={() => setMapAttempt((attempt) => attempt + 1)} className="pointer-events-auto mt-1 min-h-11 text-sm font-semibold text-primary underline">
                  Retry map
                </button>
              )}
            </div>
          </div>
        )}
      </div>
      <div className="journey-map-tools journey-map-buttons absolute flex gap-2">
        {showLocation && <button type="button" title={locationAction} aria-label={locationAction} onClick={requestLocation} disabled={locationState === "locating"} className="grid size-11 place-items-center rounded-xl border bg-card text-primary shadow-md">
          <LocateFixed className="size-5" aria-hidden />
        </button>}
        {(endpoint || overviewStops.length > 0) && <button type="button" title="Frame journey" aria-label="Frame journey" onClick={() => { cameraManual.current = false; setCameraReset((value) => value + 1); }} className="grid size-11 place-items-center rounded-xl border bg-card text-primary shadow-md">
          <ScanLine className="size-5" aria-hidden />
        </button>}
      </div>
      {(routeKey || onPickCoordinate || unmappedStageName || locationFeedback) && (
        <div className="journey-map-tools journey-map-status absolute max-w-[68%] rounded-xl border bg-card px-3 py-2 text-xs shadow-md" role="status">
          {onPickCoordinate ? detail : unmappedStageName ? `${unmappedStageName} · Map pin pending verification` : routeStatus || (routeKey ? pendingRoute === routeKey || autoRoute ? "Finding a driving route…" : "Driving route" : locationFeedback)}
          {routeKey && !autoRoute && !activePreview && !pendingRoute && <button type="button" onClick={previewRoute} className="ml-2 min-h-8 font-semibold text-primary underline">Preview</button>}
          {activePreview?.error && <button type="button" onClick={previewRoute} disabled={pendingRoute === routeKey} className="ml-2 min-h-8 font-semibold text-primary underline">Retry</button>}
          {activePreview?.error && mapsHref && <a href={mapsHref} target="_blank" rel="noreferrer" className="ml-2 inline-flex min-h-8 items-center gap-1 font-semibold text-primary underline">Open in Maps <ArrowUpRight className="size-3" aria-hidden /></a>}
          {routeKey && locationFeedback && <p className="text-muted-foreground">{locationFeedback}</p>}
        </div>
      )}
    </section>
  );
}

"use client";

import { PASSENGER_TERMINUS } from "@/lib/passenger-terminus";

import { useCallback, useEffect, useRef, useState } from "react";
import { ArrowUpRight, LocateFixed, MapPin } from "lucide-react";
import { api } from "@/lib/client";
import { MAP_STYLE_URL } from "@/lib/map-proxy";
import { isOnOffstageRoute, OFFSTAGE_ROUTE_CORRIDOR_METERS } from "@/lib/offstage-quote-core";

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
  onRejectCoordinate?: () => void;
  detail: string;
  reverse?: boolean;
  routeOrigin?: MapPoint;
};

type PickupMapProps = {
  origin?: MapPoint;
  stops?: MapPoint[];
  cabs?: MapCab[];
  cabCount?: number;
  selectedStopId?: string | null;
  onSelectStop?: (id: string) => void;
  heightClassName?: string;
  caption?: string;
  onPickCoordinate?: (location: { lat: number; lng: number }) => void;
  onRejectCoordinate?: () => void;
  pinMustFollowRoute?: boolean;
  detail?: string;
  showLocation?: boolean;
  /** Poll the newest GPS fix of every active pooled cab and glide the markers to it. */
  live?: boolean;
  /** Frame the selected stop and its route origin. */
  fitStops?: boolean;
  /** Frame the visible stage network while no stop is selected. */
  fitOverview?: boolean;
  stageLayout?: boolean;
  unmappedStageName?: string;
  reverse?: boolean;
  routeOrigin?: MapPoint;
  showOriginMarker?: boolean;
  showDrivingDirections?: boolean;
};

type LiveCabFix = {
  id: string;
  lat: number;
  lng: number;
};

const LIVE_POLL_MS = 5_000;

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
  stops = EMPTY_STOPS,
  cabs = EMPTY_CABS,
  cabCount = 0,
  selectedStopId = null,
  onSelectStop,
  onPickCoordinate,
  onRejectCoordinate,
  pinMustFollowRoute = false,
  heightClassName = "h-[220px]",
  caption = "Your pickup area",
  detail = "Mombasa Terminus · Miritini",
  showLocation = true,
  live = true,
  fitStops = false,
  fitOverview = false,
  stageLayout = false,
  unmappedStageName,
  reverse = false,
  routeOrigin,
  showOriginMarker = true,
  showDrivingDirections = true,
}: PickupMapProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<import("maplibre-gl").Map | null>(null);
  const maplibreRef = useRef<typeof import("maplibre-gl") | null>(null);
  const locationMarkerRef = useRef<import("maplibre-gl").Marker | null>(null);
  const stopSelectionRef = useRef(onSelectStop);
  const coordinateSelectionRef = useRef(onPickCoordinate);
  const rejectCoordinateRef = useRef(onRejectCoordinate);
  const pinMustFollowRouteRef = useRef(pinMustFollowRoute);
  const routePointsRef = useRef<[number, number][] | null>(null);
  const fitCabRef = useRef<MapCab | undefined>(undefined);
  const stopMarkersRef = useRef<Map<string, import("maplibre-gl").Marker>>(new Map());
  const liveLayerRef = useRef<
    Map<string, { marker: import("maplibre-gl").Marker; lng: number; lat: number; toLng: number; toLat: number }>
  >(new Map());
  const [nearViewport, setNearViewport] = useState(() => typeof IntersectionObserver === "undefined");
  const mapReadyRef = useRef(false);
  const [mapReady, setMapReady] = useState(0);
  const [mapAttempt, setMapAttempt] = useState(0);
  const [mapState, setMapState] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [locationState, setLocationState] = useState<"idle" | "locating" | "found" | "denied" | "unavailable">("idle");
  const [location, setLocation] = useState<[number, number] | null>(null);
  const [liveCabCount, setLiveCabCount] = useState(0);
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

  const previewRoute = useCallback(async () => {
    if (!start || !end || pendingRoute === routeKey) return;
    routeRequest.current?.abort();
    const controller = new AbortController();
    routeRequest.current = controller;
    setPendingRoute(routeKey);
    const coordinate = (point: MapPoint) => ({ latitude: point.lat, longitude: point.lng });
    try {
      const result = await api<{ points: [number, number][]; distanceMeters: number; durationSeconds: number }>("/api/ride-map", {
        body: { action: "route", origin: coordinate(start), destination: coordinate(end) },
        signal: controller.signal,
        timeoutMs: 15_000,
      });
      if (!controller.signal.aborted) setPreview({
        key: routeKey,
        points: result.points,
        km: Math.round(result.distanceMeters / 100) / 10,
        minutes: Math.max(1, Math.round(result.durationSeconds / 60)),
      });
    } catch (error) {
      if (!controller.signal.aborted) setPreview({ key: routeKey, error: error instanceof Error ? error.message : "Could not load the driving route." });
    } finally {
      if (routeRequest.current === controller) setPendingRoute("");
    }
  }, [end, pendingRoute, routeKey, start]);

  useEffect(() => {
    if (!onPickCoordinate || !pinMustFollowRoute || mapState !== "ready" || !routeKey || activePreview || pendingRoute === routeKey) return;
    const request = window.setTimeout(() => { void previewRoute(); }, 0);
    return () => window.clearTimeout(request);
  }, [activePreview, mapState, onPickCoordinate, pendingRoute, pinMustFollowRoute, previewRoute, routeKey]);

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

        const map = new maplibregl.Map({
          container: containerRef.current,
          style: process.env.NEXT_PUBLIC_MIRELI_MAP_STYLE_URL || MAP_STYLE_URL,
          center: [origin.lng, origin.lat],
          zoom: 12.4,
          scrollZoom: false,
          attributionControl: { compact: true },
        });
        mapRef.current = map;
        map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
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
          markers.push(new maplibregl.Marker({ element: originElement })
            .setLngLat([origin.lng, origin.lat])
            .setPopup(new maplibregl.Popup({ offset: 12 }).setText(origin.name))
            .addTo(map));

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
      for (const stopMarker of stopMarkersRef.current.values()) stopMarker.remove();
      stopMarkersRef.current.clear();
      mapReadyRef.current = false;
      locationMarkerRef.current?.remove();
      locationMarkerRef.current = null;
      mapRef.current?.remove();
      mapRef.current = null;
    };
  }, [nearViewport, origin.id, origin.name, origin.lat, origin.lng, mapAttempt]);

  useEffect(() => {
    const map = mapRef.current;
    const maplibregl = maplibreRef.current;
    if (!live || !map || !maplibregl || !mapReadyRef.current || !mapReady) return;
    let disposed = false;
    let animationFrame: number;
    const cabLayer = liveLayerRef.current;
    const syncCabs = (fixes: LiveCabFix[]) => {
      const seen = new Set<string>();
      for (const fix of fixes) {
        if (!fix.id || !Number.isFinite(fix.lat) || !Number.isFinite(fix.lng)) continue;
        seen.add(fix.id);
        const existing = cabLayer.get(fix.id);
        if (existing) {
          existing.toLng = fix.lng;
          existing.toLat = fix.lat;
        } else {
          const element = document.createElement("div");
          element.className = "mireli-map-marker mireli-map-marker--cab mireli-map-marker--live";
          element.setAttribute("aria-hidden", "true");
          const marker = new maplibregl.Marker({ element })
            .setLngLat([fix.lng, fix.lat])
            .setPopup(new maplibregl.Popup({ offset: 12 }).setText("Pooled cab · on its way"))
            .addTo(map);
          cabLayer.set(fix.id, { marker, lng: fix.lng, lat: fix.lat, toLng: fix.lng, toLat: fix.lat });
        }
      }
      for (const [id, cab] of Array.from(cabLayer)) {
        if (!seen.has(id)) {
          cab.marker.remove();
          cabLayer.delete(id);
        }
      }
      setLiveCabCount(cabLayer.size);
    };
    const poll = async () => {
      if (typeof document !== "undefined" && document.hidden) return;
      try {
        const response = await fetch("/api/live-cabs", { cache: "no-store" });
        if (!response.ok || disposed) return;
        const data = (await response.json()) as { cabs?: LiveCabFix[] };
        if (!disposed) syncCabs(Array.isArray(data.cabs) ? data.cabs : []);
      } catch {
        // The next tick retries; a quiet map beats an error toast.
      }
    };
    void poll();
    const liveTimer = window.setInterval(() => void poll(), LIVE_POLL_MS);
    const glide = () => {
      if (disposed) return;
      for (const cab of cabLayer.values()) {
        const dLng = cab.toLng - cab.lng;
        const dLat = cab.toLat - cab.lat;
        if (Math.abs(dLng) < 1e-5 && Math.abs(dLat) < 1e-5) continue;
        cab.lng += dLng * 0.05;
        cab.lat += dLat * 0.05;
        cab.marker.setLngLat([cab.lng, cab.lat]);
      }
      animationFrame = requestAnimationFrame(glide);
    };
    animationFrame = requestAnimationFrame(glide);
    return () => {
      disposed = true;
      window.clearInterval(liveTimer);
      cancelAnimationFrame(animationFrame);
      for (const cab of cabLayer.values()) cab.marker.remove();
      cabLayer.clear();
    };
  }, [live, mapReady]);

  useEffect(() => {
    const map = mapRef.current;
    const maplibregl = maplibreRef.current;
    if (!map || !maplibregl || !mapReady || !mapReadyRef.current) return;
    const markers = cabs.map((cab) => {
      const element = document.createElement("div");
      element.className = "mireli-map-marker mireli-map-marker--cab mireli-map-marker--live";
      element.setAttribute("aria-hidden", "true");
      return new maplibregl.Marker({ element }).setLngLat([cab.lng, cab.lat])
        .setPopup(new maplibregl.Popup({ offset: 12 }).setText(cab.label ?? "Assigned driver")).addTo(map);
    });
    return () => { for (const marker of markers) marker.remove(); };
  }, [cabs, mapReady]);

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
      if (!marker) {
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
      element.className = [
        "mireli-map-marker mireli-map-marker--stop",
        selected ? "mireli-map-marker--selected" : "",
        onSelectStop ? "mireli-map-marker--interactive" : "",
        stageLayout ? "mireli-map-marker--stage" : "",
        onSelectStop && /^[A-Z]{3}$/.test(stop.id) ? "mireli-map-marker--airport" : "",
      ].filter(Boolean).join(" ");
      if (onSelectStop) {
        element.setAttribute("aria-label", stop.name);
        element.setAttribute("aria-pressed", String(selected));
        if (stageLayout) {
          element.dataset.stageName = stop.name;
          element.title = stop.name;
        }
        element.textContent = /^[A-Z]{3}$/.test(stop.id) ? stop.id : "";
      }
    }

  }, [stops, selectedStopId, mapReady, onSelectStop, stageLayout]);

  const focusLat = fitStops ? endpoint?.lat : undefined;
  const focusLng = fitStops ? endpoint?.lng : undefined;
  const overviewStops = fitOverview && !endpoint ? stops : EMPTY_STOPS;
  const trackedCabId = cabs[0]?.id;
  useEffect(() => { fitCabRef.current = cabs[0]; }, [cabs]);
  useEffect(() => {
    const map = mapRef.current;
    const maplibregl = maplibreRef.current;
    if (!map || !maplibregl || !mapReadyRef.current) return;
    const bounds = new maplibregl.LngLatBounds();
    if (focusLat !== undefined && focusLng !== undefined) {
      bounds.extend([focusLng, focusLat]);
      const cab = fitCabRef.current;
      if (cab && cab.id === trackedCabId) bounds.extend([cab.lng, cab.lat]);
    } else {
      for (const stop of overviewStops) bounds.extend([stop.lng, stop.lat]);
    }
    if (bounds.isEmpty()) return;
    if (showDrivingDirections) bounds.extend([routeAnchor.lng, routeAnchor.lat]);
    map.fitBounds(bounds, { padding: overviewStops.length ? 40 : 48, maxZoom: 13, duration: 400 });
  }, [focusLat, focusLng, mapReady, overviewStops, routeAnchor.lng, routeAnchor.lat, showDrivingDirections, trackedCabId]);

  const routePoints = activePreview?.points;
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
      id: routeLayer, type: "line", source: routeLayer,
      layout: { "line-cap": "round", "line-join": "round" },
      paint: { "line-color": "#12576a", "line-width": 5 },
    });
    const bounds = new maplibregl.LngLatBounds();
    for (const point of routePoints) bounds.extend(point);
    map.fitBounds(bounds, { padding: 36, maxZoom: 14, duration: 400 });
    return () => {
      if (mapRef.current !== map) return;
      if (map.getLayer(routeLayer)) map.removeLayer(routeLayer);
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
    map.easeTo({ center: location, duration: 500 });
  }, [location, mapReady]);

  const requestLocation = useCallback(() => {
    if (!navigator.geolocation) {
      setLocationState("unavailable");
      return;
    }
    setLocationState("locating");
    navigator.geolocation.getCurrentPosition(
      position => {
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
  const stopLabel = live && stops.length > 0 ? `${stops.length} approved stop${stops.length > 1 ? "s" : ""} · ${detail}` : detail;
  const locationFeedback =
    locationState === "denied" ? "Allow location in your browser settings, then retry." :
    locationState === "unavailable" ? "Could not get your location. You can still choose a stop." :
    locationState === "found" ? (mapState === "ready" ? "Your location is on the map." : "Location found.") : "";
  const locationAction = locationState === "locating" ? "Finding location…" : locationState === "idle" ? "Use my location" : "Retry location";
  const routeStatus = activePreview?.error ?? (routePoints ? `${activePreview?.km} km · About ${activePreview?.minutes} min` : "");
  const mapsHref = directions ? `https://www.google.com/maps/dir/?${directions}` : undefined;

  return (
    <section id="passenger-ride-map" className={stageLayout ? "bg-card" : "scroll-mt-24 overflow-hidden rounded-2xl border bg-card"} aria-label={caption}>
      <div className="relative bg-muted">
        <div
          ref={containerRef}
          className={`relative w-full overflow-hidden ${heightClassName}${showOriginMarker ? "" : " [&_.mireli-map-marker--origin]:hidden"}${onPickCoordinate ? " [&_.maplibregl-canvas]:cursor-crosshair" : ""}`}
          role={onSelectStop ? "region" : "img"}
          aria-label={`${caption}. ${stopLabel}.`}
        />
        {stageLayout && showLocation && locationState !== "found" && (
          <button
            type="button"
            title={locationAction}
            aria-label={locationAction}
            onClick={requestLocation}
            disabled={locationState === "locating"}
            className="absolute left-2.5 top-2.5 grid size-11 place-items-center rounded-lg border bg-card text-primary shadow-sm focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-60"
          >
            <LocateFixed className="size-5" aria-hidden />
          </button>
        )}
        {mapState !== "ready" && (
          <div className="pointer-events-none absolute inset-0 grid place-items-center px-4 text-center">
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
      {stageLayout ? (
        <div className="space-y-2 border-t px-3 py-3 sm:px-4">
          {onPickCoordinate ? (
            <>
              <p className="text-sm text-muted-foreground">{detail}</p>
              {pinMustFollowRoute && (
                <p role="status" className="text-xs text-muted-foreground">
                  {pendingRoute === routeKey
                    ? "Loading the selected road route…"
                    : routePoints
                      ? `Choose a point within ${OFFSTAGE_ROUTE_CORRIDOR_METERS} metres of the highlighted route.`
                      : "The route line is required before you can pin this shared ride location."}
                </p>
              )}
              {activePreview?.error && (
                <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                  <span role="alert">{activePreview.error}</span>
                  <button type="button" onClick={previewRoute} disabled={pendingRoute === routeKey}
                    className="min-h-11 font-semibold text-primary underline underline-offset-4 disabled:opacity-50">
                    Retry route
                  </button>
                </div>
              )}
            </>
          ) : endpoint || unmappedStageName ? (
            <>
              <p className="flex items-start gap-2 text-sm font-semibold">
                <MapPin className="mt-0.5 size-4 shrink-0 text-primary" aria-hidden />
                <span className="min-w-0 wrap-break-word">{endpoint?.name ?? unmappedStageName}</span>
              </p>
              {mapsHref ? (
                <div className="flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
                  {routePoints?.length ? (
                    <p role="status" className="text-sm font-medium tabular-nums text-muted-foreground">{routeStatus}</p>
                  ) : (
                    <button type="button" onClick={previewRoute} disabled={mapState !== "ready" || pendingRoute === routeKey}
                      className="min-h-11 rounded-lg bg-primary px-2.5 text-xs font-semibold text-primary-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary disabled:opacity-55">
                      {pendingRoute === routeKey ? "Finding route…" : "Preview driving route"}
                    </button>
                  )}
                  <a href={mapsHref} target="_blank" rel="noreferrer" aria-label="Open in Maps (Google Maps)"
                    className="inline-flex min-h-11 items-center gap-1 px-1 text-xs font-semibold text-primary underline underline-offset-4">
                    Open in Maps <ArrowUpRight className="size-3.5" aria-hidden />
                  </a>
                </div>
              ) : (
                <p className="text-xs text-muted-foreground">Map pin pending verification.</p>
              )}
              {activePreview?.error && <p role="status" className="text-xs text-muted-foreground">{activePreview.error}</p>}
            </>
          ) : (
            <p className="text-sm text-muted-foreground">Choose a stage to preview a driving route.</p>
          )}
          {locationFeedback && <p role="status" className="text-xs text-muted-foreground">{locationFeedback}</p>}
        </div>
      ) : <>
      <div className="flex items-center justify-between gap-3 px-3.5 py-3">
        <div className="min-w-0">
          <p className="text-sm font-semibold">{caption}</p>
          <p className="text-xs text-muted-foreground">{stopLabel}</p>
          <p role="status" className="text-xs text-muted-foreground">{locationFeedback}</p>
        </div>
        <div className="flex flex-wrap items-center justify-end gap-2">
          {mapsHref && (
            <a href={mapsHref} target="_blank" rel="noreferrer"
              className="inline-flex min-h-11 items-center rounded-full px-2.5 text-xs font-semibold text-primary underline underline-offset-4">
              Directions
            </a>
          )}
          {showLocation && locationState !== "found" && (
            <button
              type="button"
              onClick={requestLocation}
              disabled={locationState === "locating"}
              className="min-h-11 rounded-full border px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-muted-foreground transition-colors hover:text-foreground"
            >
              {locationAction}
            </button>
          )}
          {live && <span className="rounded-full bg-secondary px-2.5 py-1 text-[10px] font-semibold uppercase tracking-wide text-secondary-foreground">
            {liveCabCount > 0
              ? `${liveCabCount} live`
              : cabCount > 0
                ? `${cabCount} cab${cabCount > 1 ? "s" : ""} ready`
                : "Mombasa"}
          </span>}
        </div>
      </div>
      {mapsHref && (
        <div className="flex flex-wrap items-center gap-x-3 border-t px-3.5 py-1">
          <button type="button" onClick={previewRoute} disabled={mapState !== "ready" || pendingRoute === routeKey}
            className="min-h-11 text-sm font-semibold text-primary underline underline-offset-4 disabled:opacity-50">
            {pendingRoute === routeKey ? "Finding driving route…" : "Preview driving route"}
          </button>
          <p role="status" className="text-xs text-muted-foreground">{routeStatus}</p>
        </div>
      )}
      </>}
    </section>
  );
}

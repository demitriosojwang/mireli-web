"use client";

import { useEffect, useRef, useState } from "react";
import { useParams } from "next/navigation";
import { SiteHeader } from "@/components/site-chrome";
import { Button } from "@/components/ui/button";
import { api, useMe } from "@/lib/client";
import { fmtDateTime } from "@/lib/format";
import { ArrowLeft, MapPin, Phone, Radio, ScanLine } from "lucide-react";
import Link from "next/link";
import { MapWorkspace, useMapInsets } from "@/components/passenger/MapWorkspace";
import { PASSENGER_TERMINUS } from "@/lib/passenger-terminus";

type TrackData = {
  bookingCode: string;
  bookingStatus: string;
  departureAt: string | null;
  phase: "no_trip" | "scheduled" | "approaching" | "boarding" | "on_the_road" | "unavailable";
  etaSeconds: number | null;
  arrivalEtaSeconds: number | null;
  routeDistanceMeters: number | null;
  driver: { name: string; plate: string; cabType: string; phone?: string | null } | null;
  canEstimatePickup: boolean;
  pickup: { name: string; lat: number; lng: number } | null;
  target: { name: string; lat: number; lng: number } | null;
  route: number[][] | null;
  cab: {
    lat: number;
    lng: number;
    bearingDeg: number | null;
    recordedAt: string;
  } | null;
};

type RouteEstimate = { key: string; coordinates: TrackData["route"]; pickupEta: number | null; arrivalEta: number | null; distance: number | null };

const POLL_MS = 5_000;
const ROUTE_SOURCE = "passenger-trip-route";

function routeKey(track: TrackData) {
  const target = track.target;
  return track.cab && target && (track.canEstimatePickup || track.phase === "on_the_road") ? `${target.lng}:${target.lat}:${track.canEstimatePickup}` : null;
}

/**
 * Bolt-style live tracking for one booking. The map is the same MapLibre
 * engine as the booking map; the marker is the passenger's own cab's newest
 * GPS fix, polled and glided between polls. No driver identity is shown
 * beyond what the bookings list already shows.
 */
export default function TrackPage() {
  const { id } = useParams<{ id: string }>();
  const { me, loading: meLoading } = useMe();
  return <TrackingPage key={id + ":" + (me?.session?.id ?? "")} id={id} sessionId={me?.session?.id} meLoading={meLoading} />;
}

function TrackingPage({ id, sessionId, meLoading }: { id: string; sessionId?: string; meLoading: boolean }) {
  const [track, setTrack] = useState<TrackData | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [route, setRoute] = useState<RouteEstimate | null>(null);

  useEffect(() => {
    if (!sessionId || !id) return;
    const controller = new AbortController();
    const endpoint = "/api/bookings/" + encodeURIComponent(id) + "/track";
    let timer: number | undefined;
    let routeTimer = 0;
    let routeRequest = 0;
    let lastRouteKey: string | null = null;
    let pending: AbortController | undefined;
    const poll = async () => {
      let timeout: number | undefined;
      try {
        if (document.hidden) return;
        pending = new AbortController();
        const request = pending;
        timeout = window.setTimeout(() => request.abort(), 12_000);
        const res = await fetch(endpoint, { cache: "no-store", signal: request.signal });
        if (controller.signal.aborted) return;
        if (res.status === 401 || res.status === 404) {
          setTrack(null);
          setError(res.status === 401 ? "Sign in to track your ride." : "Booking not found.");
          controller.abort();
          return;
        }
        if (!res.ok) throw new Error("Could not refresh tracking");
        const data: TrackData = await res.json();
        if (controller.signal.aborted) return;
        setTrack(data);
        setError(null);
        if (data.phase === "unavailable") {
          controller.abort();
          return;
        }
        const key = routeKey(data);
        if (key !== lastRouteKey) {
          lastRouteKey = key;
          routeRequest++;
          routeTimer = 0;
          setRoute(null);
        }
        if (key && Date.now() >= routeTimer) {
          routeTimer = Date.now() + 45_000;
          const requestNumber = ++routeRequest;
          void api<TrackData>(endpoint + "?eta=1", { signal: controller.signal, timeoutMs: 14_000 })
            .then(estimate => {
              if (!controller.signal.aborted && requestNumber === routeRequest) {
                setRoute(routeKey(estimate) === key ? { key, coordinates: estimate.route, pickupEta: estimate.etaSeconds, arrivalEta: estimate.arrivalEtaSeconds, distance: estimate.routeDistanceMeters } : null);
              }
            })
            .catch(() => { if (!controller.signal.aborted && requestNumber === routeRequest) setRoute(null); });
        }
      } catch {
        if (!controller.signal.aborted) {
          routeRequest++;
          routeTimer = 0;
          setError("Could not refresh the cab’s location. Retrying…");
          setRoute(null);
        }
      } finally {
        if (timeout !== undefined) window.clearTimeout(timeout);
        pending = undefined;
        if (!controller.signal.aborted) timer = window.setTimeout(() => void poll(), POLL_MS);
      }
    };
    void poll();
    return () => {
      controller.abort();
      pending?.abort();
      if (timer !== undefined) window.clearTimeout(timer);
    };
  }, [sessionId, id]);

  const activeTrack = track && track.phase !== "unavailable" ? track : null;
  const estimate = track && !error && route?.key === routeKey(track) ? route : null;
  const status = meLoading ? "Loading your ride…" : !sessionId ? "Sign in to track your ride." :
    error && !track ? error : !track ? "Loading your ride…" :
    track.bookingStatus === "completed" ? "Trip completed" :
    track.phase === "unavailable" ? "Live tracking is unavailable for this booking." :
    track.phase === "on_the_road" ? "Your cab is on the road" :
    track.phase === "boarding" ? "Driver at pickup · Boarding" :
    track.phase === "approaching" ? "Your driver is approaching" :
    track.phase === "scheduled" ? "Waiting for departure" : "Cab assignment pending";
  const freshCab = error ? null : activeTrack?.cab;
  const eta = estimate?.pickupEta ?? estimate?.arrivalEta;
  return (
    <MapWorkspace
      mode={track?.phase ?? "loading"}
      header={
        <div className="overflow-hidden rounded-2xl border bg-card shadow-md">
          <SiteHeader subtitle="My rides" />
          <Button variant="ghost" className="min-h-11 w-full justify-start px-4" asChild>
            <Link href="/bookings"><ArrowLeft className="size-4" /> Back to my rides</Link>
          </Button>
        </div>
      }
      map={<TrackMap track={activeTrack} cab={freshCab ?? null} coordinates={estimate?.coordinates} />}
      summary={
        <div className="space-y-1.5 border-b pb-3">
          <p className="flex items-center gap-2 text-xs font-semibold text-muted-foreground">
            <Radio className={`size-4 ${freshCab ? "text-primary" : ""}`} aria-hidden />
            {freshCab ? "Live location" : "Ride status"}
          </p>
          <h1 className="text-lg font-semibold tracking-tight" aria-live="polite">{status}</h1>
          {eta != null && <p className="text-sm font-medium">{estimate?.pickupEta != null ? "Estimated pickup" : "Estimated arrival"} in {Math.max(1, Math.ceil(eta / 60))} min
            {estimate?.distance != null && ` · ${(estimate.distance / 1000).toFixed(1)} km`}
          </p>}
        </div>
      }
    >
      <div className="space-y-3 py-2 text-sm">
        {error && track && <p role="status" className="text-muted-foreground">{error}</p>}
        {activeTrack?.target && <p className="flex items-center gap-2 font-medium"><MapPin className="size-4 text-primary" aria-hidden />{activeTrack.target.name}</p>}
        {activeTrack?.driver && (
          <div className="flex items-center justify-between gap-2 rounded-xl border px-3 py-2">
            <div>
              <p className="font-semibold">{activeTrack.driver.name}</p>
              <p className="text-muted-foreground">{activeTrack.driver.cabType} · {activeTrack.driver.plate}</p>
            </div>
            {activeTrack.driver.phone && <Button variant="outline" className="min-h-11" asChild>
              <a href={`tel:${activeTrack.driver.phone}`}><Phone className="size-4" aria-hidden /> Call driver</a>
            </Button>}
          </div>
        )}
        {activeTrack?.departureAt && <p>Departure {fmtDateTime(activeTrack.departureAt)}</p>}
        {freshCab && <p className="text-xs text-muted-foreground">Location updated {fmtDateTime(freshCab.recordedAt)}</p>}
        {activeTrack && !freshCab && !error && <p className="text-muted-foreground">Waiting for a current driver location.</p>}
        {track && <p className="font-mono text-xs text-muted-foreground">{track.bookingCode}</p>}
      </div>
    </MapWorkspace>
  );
}

function TrackMap({ track, cab, coordinates }: { track: TrackData | null; cab: TrackData["cab"]; coordinates?: TrackData["route"] }) {
  const { top, right, bottom, left, canFit } = useMapInsets();
  const manual = useRef(false);
  const [cameraReset, setCameraReset] = useState(0);
  const [mapAttempt, setMapAttempt] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<import("maplibre-gl").Map | null>(null);
  const maplibreRef = useRef<typeof import("maplibre-gl") | null>(null);
  const cabMarkerRef = useRef<import("maplibre-gl").Marker | null>(null);
  const pickupMarkerRef = useRef<import("maplibre-gl").Marker | null>(null);
  const glideRef = useRef<{ lng: number; lat: number; toLng: number; toLat: number } | null>(null);
  const [mapReady, setMapReady] = useState(false);
  const [mapFailed, setMapFailed] = useState(false);

  // Map lifecycle: created once per mount.
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;
    let disposed = false;
    let animationFrame: number | undefined;
    let loadTimeout: number | undefined;
    let resizeObserver: ResizeObserver | null = null;
    let resizeCheck: (() => void) | null = null;

    const start = async () => {
      try {
        const maplibregl = await import("maplibre-gl");
        if (disposed || !containerRef.current) return;
        maplibreRef.current = maplibregl;
        maplibregl.setWorkerUrl("/maplibre-gl-worker.mjs");
        const { MAP_STYLE_URL } = await import("@/lib/map-proxy");
        if (disposed || !containerRef.current) return;
        const map = new maplibregl.Map({
          container: containerRef.current,
          style: process.env.NEXT_PUBLIC_MIRELI_MAP_STYLE_URL || MAP_STYLE_URL,
          center: [PASSENGER_TERMINUS.lng, PASSENGER_TERMINUS.lat],
          zoom: 12.5,
          scrollZoom: false,
          attributionControl: { compact: true },
        });
        mapRef.current = map;
        map.on("movestart", event => { if (event.originalEvent) manual.current = true; });
        loadTimeout = window.setTimeout(() => { if (!disposed) setMapFailed(true); }, 10_000);
        map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
        resizeCheck = () => {
          if (!disposed) map.resize();
        };
        resizeCheck();
        resizeObserver = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(resizeCheck);
        resizeObserver?.observe(container);
        window.addEventListener("resize", resizeCheck);
        window.visualViewport?.addEventListener("resize", resizeCheck);
        map.on("load", () => {
          if (disposed) return;
          window.clearTimeout(loadTimeout);
          map.addSource(ROUTE_SOURCE, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
          map.addLayer({
            id: ROUTE_SOURCE + "-outline", source: ROUTE_SOURCE, type: "line",
            layout: { "line-join": "round", "line-cap": "round" },
            paint: { "line-color": "#ffffff", "line-width": 9 },
          });
          map.addLayer({
            id: ROUTE_SOURCE, source: ROUTE_SOURCE, type: "line",
            layout: { "line-join": "round", "line-cap": "round" },
            paint: { "line-color": "#12576a", "line-width": 5 },
          });
          setMapReady(true);
          setMapFailed(false);
        });
        map.on("error", () => { if (!disposed && !map.isStyleLoaded()) setMapFailed(true); });
        const glide = () => {
          if (disposed) return;
          const g = glideRef.current;
          if (g) {
            const dLng = g.toLng - g.lng;
            const dLat = g.toLat - g.lat;
            if (Math.abs(dLng) >= 1e-5 || Math.abs(dLat) >= 1e-5) {
              g.lng += dLng * 0.05;
              g.lat += dLat * 0.05;
              cabMarkerRef.current?.setLngLat([g.lng, g.lat]);
            }
          }
          animationFrame = requestAnimationFrame(glide);
        };
        animationFrame = requestAnimationFrame(glide);
      } catch {
        if (!disposed) setMapFailed(true);
      }
    };
    void start();
    return () => {
      disposed = true;
      window.clearTimeout(loadTimeout);
      if (animationFrame !== undefined) cancelAnimationFrame(animationFrame);
      resizeObserver?.disconnect();
      if (resizeCheck) {
        window.removeEventListener("resize", resizeCheck);
        window.visualViewport?.removeEventListener("resize", resizeCheck);
      }
      cabMarkerRef.current?.remove();
      pickupMarkerRef.current?.remove();
      cabMarkerRef.current = null;
      pickupMarkerRef.current = null;
      glideRef.current = null;
      mapRef.current?.remove();
      mapRef.current = null;
    };
  }, [mapAttempt]);

  const targetLat = track?.target?.lat;
  const targetLng = track?.target?.lng;
  const targetName = track?.target?.name;

  const approaching = track?.phase !== "on_the_road";
  useEffect(() => {
    if (!mapReady) return;
    const map = mapRef.current;
    map?.setPaintProperty(ROUTE_SOURCE, "line-dasharray", approaching ? [1.6, 1.3] : [1, 0]);
    map?.getSource<import("maplibre-gl").GeoJSONSource>(ROUTE_SOURCE)?.setData({
      type: "FeatureCollection",
      features: coordinates && coordinates.length >= 2 ? [{
        type: "Feature", properties: {}, geometry: { type: "LineString", coordinates },
      }] : [],
    });
  }, [mapReady, coordinates, approaching]);

  // The target switches from pickup to drop-off as the passenger boards.
  useEffect(() => {
    const map = mapRef.current;
    const maplibregl = maplibreRef.current;
    if (!map || !maplibregl || !mapReady) return;
    if (targetLng === undefined || targetLat === undefined || !targetName) {
      pickupMarkerRef.current?.remove();
      pickupMarkerRef.current = null;
      return;
    }
    if (!pickupMarkerRef.current) {
      const element = document.createElement("div");
      element.className = "mireli-map-marker mireli-map-marker--origin";
      element.setAttribute("aria-hidden", "true");
      pickupMarkerRef.current = new maplibregl.Marker({ element })
        .setLngLat([targetLng, targetLat])
        .addTo(map);
    }
    pickupMarkerRef.current.getElement().classList.toggle("mireli-map-marker--dropoff", !approaching);
    pickupMarkerRef.current.getElement().classList.toggle("mireli-map-marker--pickup", approaching);
    pickupMarkerRef.current.setLngLat([targetLng, targetLat])
      .setPopup(new maplibregl.Popup({ offset: 12 }).setText(targetName));
  }, [mapReady, targetLng, targetLat, targetName, approaching]);

  // Cab marker: created on first fix, glided on every later fix.
  useEffect(() => {
    const map = mapRef.current;
    const maplibregl = maplibreRef.current;
    if (!map || !maplibregl || !mapReady) return;
    if (!cab) {
      cabMarkerRef.current?.remove();
      cabMarkerRef.current = null;
      glideRef.current = null;
      return;
    }
    if (!cabMarkerRef.current) {
      const element = document.createElement("div");
      element.dataset.liveDriver = "";
      element.className = "pointer-events-none h-11 w-7 bg-[url('/markers/live-cab.svg')] bg-contain bg-center bg-no-repeat drop-shadow-md";
      element.setAttribute("aria-hidden", "true");
      cabMarkerRef.current = new maplibregl.Marker({ element, rotationAlignment: "map" })
        .setLngLat([cab.lng, cab.lat])
        .addTo(map);
      glideRef.current = { lng: cab.lng, lat: cab.lat, toLng: cab.lng, toLat: cab.lat };
    } else {
      const g = glideRef.current;
      if (g) {
        const north = cab.lat - g.toLat;
        const east = (cab.lng - g.toLng) * Math.cos(cab.lat * Math.PI / 180);
        if (cab.bearingDeg == null && Math.hypot(north, east) > 0.00004) {
          cabMarkerRef.current.setRotation(Math.atan2(east, north) * 180 / Math.PI);
        }
        g.toLng = cab.lng;
        g.toLat = cab.lat;
      }
    }
    if (typeof cab.bearingDeg === "number" && Number.isFinite(cab.bearingDeg)) {
      cabMarkerRef.current.setRotation(cab.bearingDeg);
    }
  }, [mapReady, cab]);

  const cabLat = cab?.lat;
  const cabLng = cab?.lng;
  useEffect(() => {
    manual.current = false;
  }, [targetLat, targetLng]);

  useEffect(() => {
    const map = mapRef.current;
    const maplibre = maplibreRef.current;
    if (!mapReady || !map || !maplibre || !canFit || manual.current) return;
    const bounds = new maplibre.LngLatBounds();
    if (targetLng !== undefined && targetLat !== undefined) bounds.extend([targetLng, targetLat]);
    if (cabLng !== undefined && cabLat !== undefined) bounds.extend([cabLng, cabLat]);
    for (const [lng, lat] of coordinates ?? []) bounds.extend([lng, lat]);
    if (bounds.isEmpty()) return;
    const timer = window.setTimeout(() => {
      if (manual.current) return;
      map.fitBounds(bounds, {
        padding: { top: top + 36, right: right + 58, bottom: bottom + 27, left: left + 27 },
        maxZoom: 15,
        duration: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 550,
      });
    }, 120);
    return () => window.clearTimeout(timer);
  }, [mapReady, canFit, top, right, bottom, left, targetLat, targetLng, cabLat, cabLng, coordinates, cameraReset]);

  return (
    <div className="relative size-full bg-muted">
      <div ref={containerRef} className="size-full overflow-hidden" role="region" aria-label="Live ride map" />
      {mapReady && (cab || targetName) && (
        <button type="button" aria-label="Frame journey" title="Frame journey" className="journey-map-tools journey-map-buttons absolute grid size-11 place-items-center rounded-xl border bg-card text-primary shadow-md"
          onClick={() => { manual.current = false; setCameraReset(value => value + 1); }}>
          <ScanLine className="size-5" aria-hidden />
        </button>
      )}
      {!mapReady && (
        <div className="journey-map-message pointer-events-none absolute grid place-items-center">
          <div className="rounded-xl bg-card px-3 py-2 text-center text-sm shadow-md" role="status">
            {mapFailed ? (
              <>Map unavailable <button className="pointer-events-auto min-h-9 font-semibold text-primary underline" onClick={() => { setMapFailed(false); setMapAttempt(attempt => attempt + 1); }}>Retry</button></>
            ) : "Loading the live map…"}
          </div>
        </div>
      )}
    </div>
  );
}

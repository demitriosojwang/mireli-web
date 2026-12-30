"use client";

import { useMemo, useSyncExternalStore } from "react";

export type SavedPlaceSlot = "home" | "work";

export type SavedPlace = {
  slot: SavedPlaceSlot;
  label: string;
  lat: number;
  lng: number;
};

const STORAGE_KEY = "mireli:saved-places:v1";
const EMPTY = "[]";
const listeners = new Set<() => void>();

function isSavedPlace(value: unknown): value is SavedPlace {
  if (!value || typeof value !== "object") return false;
  const place = value as Record<string, unknown>;
  return (
    (place.slot === "home" || place.slot === "work") &&
    typeof place.label === "string" &&
    place.label.trim().length > 0 &&
    typeof place.lat === "number" &&
    Number.isFinite(place.lat) &&
    typeof place.lng === "number" &&
    Number.isFinite(place.lng)
  );
}

function readRaw(): string {
  try {
    return window.localStorage.getItem(STORAGE_KEY) ?? EMPTY;
  } catch {
    return EMPTY;
  }
}

function subscribe(onChange: () => void) {
  listeners.add(onChange);
  const onStorage = (event: StorageEvent) => {
    if (event.key === STORAGE_KEY) onChange();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onStorage);
  };
}

function writePlaces(places: SavedPlace[]) {
  try {
    if (places.length) window.localStorage.setItem(STORAGE_KEY, JSON.stringify(places.slice(0, 4)));
    else window.localStorage.removeItem(STORAGE_KEY);
  } catch {
    return;
  }
  listeners.forEach((listener) => listener());
}

/** Saved places live on this device only — nothing is uploaded until a ride is booked. */
export function useSavedPlaces(): SavedPlace[] {
  const raw = useSyncExternalStore(subscribe, readRaw, () => EMPTY);
  return useMemo(() => {
    try {
      const parsed: unknown = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed.filter(isSavedPlace) : [];
    } catch {
      return [];
    }
  }, [raw]);
}

export function savePlace(place: SavedPlace) {
  writePlaces([...readParsed().filter((item) => item.slot !== place.slot), place]);
}

export function removePlace(slot: SavedPlaceSlot) {
  writePlaces(readParsed().filter((item) => item.slot !== slot));
}

function readParsed(): SavedPlace[] {
  try {
    const parsed: unknown = JSON.parse(readRaw());
    return Array.isArray(parsed) ? parsed.filter(isSavedPlace) : [];
  } catch {
    return [];
  }
}

export function savedPlaceFor(places: SavedPlace[], slot: SavedPlaceSlot) {
  return places.find((place) => place.slot === slot) ?? null;
}

/** Prefills the City Ride booking screen with a chosen destination. */
export function rideHrefForDropoff(place: { label: string; lat: number; lng: number }) {
  const params = new URLSearchParams({
    dropoff: place.label,
    dropoffLat: String(place.lat),
    dropoffLng: String(place.lng),
  });
  return `/ride?${params.toString()}`;
}

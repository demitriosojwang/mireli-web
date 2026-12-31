/**
 * Bespoke services: request -> quote -> accept.
 *
 * Events, Tours, Business, Partners, Intercity and Delivery are arranged by
 * quotation rather than a fixed tariff. One shared engine serves all six:
 * a signed-in passenger submits a request, an administrator quotes a price,
 * and the customer accepts it. Each service has its own catalogue entry and
 * stays closed until a finance reviewer approves and enables it.
 */
import { randomBytes } from "node:crypto";
import { db } from "@/lib/db";
import { audit } from "@/lib/audit";
import { DriverError, text } from "@/lib/driver/errors";
import { isServicePubliclyAvailable, isServiceKey, SERVICE_BY_KEY } from "@/lib/services/catalogue";

export const BESPOKE_SERVICES = ["events", "tours", "business", "partners", "intercity", "delivery"] as const;
export type BespokeService = (typeof BESPOKE_SERVICES)[number];

const OPEN_STATUSES = ["submitted", "quoted", "accepted"];

function isBespoke(value: unknown): value is BespokeService {
  return typeof value === "string" && (BESPOKE_SERVICES as readonly string[]).includes(value);
}

type Actor = { id: string; name: string };

function normaliseDetails(input: unknown): string {
  if (input === undefined || input === null) return "{}";
  if (typeof input !== "object" || Array.isArray(input)) {
    throw new DriverError(400, "INVALID_DETAILS", "Request details must be an object.");
  }
  const raw = input as Record<string, unknown>;
  const clean: Record<string, string | number | boolean> = {};
  for (const [key, value] of Object.entries(raw)) {
    if (typeof key !== "string" || key.length > 40) continue;
    if (typeof value === "string") clean[key] = value.slice(0, 500);
    else if (typeof value === "number" && Number.isFinite(value)) clean[key] = value;
    else if (typeof value === "boolean") clean[key] = value;
  }
  const json = JSON.stringify(clean);
  if (json.length > 4_000) throw new DriverError(400, "INVALID_DETAILS", "Request details are too long.");
  return json;
}

export async function createServiceRequest(input: {
  service: unknown;
  passengerId: string;
  contactName: unknown;
  contactPhone: unknown;
  contactEmail?: unknown;
  details?: unknown;
  note?: unknown;
}) {
  if (!isBespoke(input.service)) {
    throw new DriverError(400, "INVALID_SERVICE", "Choose a service to request.");
  }
  const service = input.service;
  const entry = await db.serviceCatalogueEntry.findUnique({ where: { key: service } });
  if (!entry || !isServicePubliclyAvailable(entry)) {
    throw new DriverError(
      503,
      "SERVICE_UNAVAILABLE",
      `${SERVICE_BY_KEY[service]?.name ?? "This service"} is not open for requests yet.`,
    );
  }
  const contactName = text(input.contactName, "Name", 2, 100);
  const contactPhone = text(input.contactPhone, "Phone", 7, 20);
  const contactEmail = typeof input.contactEmail === "string" && input.contactEmail.trim()
    ? text(input.contactEmail, "Email", 5, 200)
    : null;
  const customerNote = typeof input.note === "string" && input.note.trim()
    ? text(input.note, "Note", 1, 500)
    : null;
  const detailsJson = normaliseDetails(input.details);

  const created = await db.serviceRequest.create({
    data: {
      reference: `SR-${randomBytes(4).toString("hex").toUpperCase()}`,
      service,
      passengerId: input.passengerId,
      contactName,
      contactPhone,
      contactEmail,
      detailsJson,
      customerNote,
    },
  });
  await audit({
    actorId: input.passengerId,
    actorName: contactName,
    actorRole: "passenger",
    action: `service_request.create.${service}`,
    entity: "service_request",
    entityId: created.id,
  });
  return serializeRequest(created);
}

type ServiceRequestRow = {
  id: string; reference: string; service: string; passengerId: string | null;
  contactName: string; contactPhone: string; contactEmail: string | null;
  detailsJson: string; status: string; quotedMinor: number | null; quoteNote: string | null;
  quotedBy: string | null; quotedAt: Date | null; acceptedAt: Date | null;
  customerNote: string | null; createdAt: Date; updatedAt: Date;
};

export function serializeRequest(row: ServiceRequestRow) {
  let details: Record<string, unknown> = {};
  try {
    const parsed = JSON.parse(row.detailsJson);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) details = parsed as Record<string, unknown>;
  } catch {
    details = {};
  }
  return {
    id: row.id,
    reference: row.reference,
    service: row.service,
    status: row.status,
    contactName: row.contactName,
    contactPhone: row.contactPhone,
    contactEmail: row.contactEmail,
    details,
    quotedMinor: row.quotedMinor,
    quoteNote: row.quoteNote,
    quotedBy: row.quotedBy,
    quotedAt: row.quotedAt?.toISOString() ?? null,
    acceptedAt: row.acceptedAt?.toISOString() ?? null,
    customerNote: row.customerNote,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listPassengerServiceRequests(passengerId: string) {
  const rows = await db.serviceRequest.findMany({
    where: { passengerId },
    orderBy: { createdAt: "desc" },
    take: 50,
  });
  return rows.map(serializeRequest);
}

export async function listAdminServiceRequests(service?: unknown) {
  const rows = await db.serviceRequest.findMany({
    where: isBespoke(service) ? { service } : {},
    orderBy: { createdAt: "desc" },
    take: 100,
  });
  return rows.map(serializeRequest);
}

/** Operator quotes a price for a submitted request. */
export async function quoteServiceRequest(input: {
  id: string;
  quotedMinor: unknown;
  quoteNote?: unknown;
  actor: Actor;
}) {
  const quotedMinor = input.quotedMinor;
  if (typeof quotedMinor !== "number" || !Number.isSafeInteger(quotedMinor) || quotedMinor < 100 || quotedMinor > 2_000_000_000) {
    throw new DriverError(400, "INVALID_QUOTE", "Enter the quote in whole shillings.");
  }
  const quoteNote = typeof input.quoteNote === "string" && input.quoteNote.trim()
    ? text(input.quoteNote, "Quote note", 1, 500)
    : null;
  const row = await db.serviceRequest.findUnique({ where: { id: input.id } });
  if (!row) throw new DriverError(404, "NOT_FOUND", "Service request not found.");
  if (row.status !== "submitted") {
    throw new DriverError(409, "REQUEST_NOT_OPEN", "Only a submitted request can be quoted.");
  }
  const updated = await db.serviceRequest.update({
    where: { id: row.id },
    data: { quotedMinor, quoteNote, quotedBy: input.actor.name, quotedAt: new Date(), status: "quoted" },
  });
  await audit({
    actorId: input.actor.id,
    actorName: input.actor.name,
    actorRole: "admin",
    action: "service_request.quoted",
    entity: "service_request",
    entityId: row.id,
    metadata: { quotedMinor, service: row.service },
  });
  return serializeRequest(updated);
}

/** Customer accepts a quoted request. */
export async function acceptServiceRequest(input: { id: string; passengerId: string }) {
  const row = await db.serviceRequest.findUnique({ where: { id: input.id } });
  if (!row) throw new DriverError(404, "NOT_FOUND", "Service request not found.");
  if (row.passengerId !== input.passengerId) {
    throw new DriverError(403, "FORBIDDEN", "This request does not belong to you.");
  }
  if (row.status !== "quoted") {
    throw new DriverError(409, "REQUEST_NOT_QUOTED", "Only a quoted request can be accepted.");
  }
  const updated = await db.serviceRequest.update({
    where: { id: row.id },
    data: { status: "accepted", acceptedAt: new Date() },
  });
  await audit({
    actorId: input.passengerId,
    actorName: row.contactName,
    actorRole: "passenger",
    action: "service_request.accepted",
    entity: "service_request",
    entityId: row.id,
  });
  return serializeRequest(updated);
}

/** Customer cancels their own open request. */
export async function cancelServiceRequest(input: { id: string; passengerId: string }) {
  const row = await db.serviceRequest.findUnique({ where: { id: input.id } });
  if (!row) throw new DriverError(404, "NOT_FOUND", "Service request not found.");
  if (row.passengerId !== input.passengerId) {
    throw new DriverError(403, "FORBIDDEN", "This request does not belong to you.");
  }
  if (!OPEN_STATUSES.includes(row.status)) {
    throw new DriverError(409, "REQUEST_CLOSED", "This request is already closed.");
  }
  const updated = await db.serviceRequest.update({
    where: { id: row.id },
    data: { status: "cancelled" },
  });
  await audit({
    actorId: input.passengerId,
    actorName: row.contactName,
    actorRole: "passenger",
    action: "service_request.cancelled",
    entity: "service_request",
    entityId: row.id,
  });
  return serializeRequest(updated);
}

export function isBespokeServiceKey(value: unknown): value is BespokeService {
  return isServiceKey(value) && isBespoke(value);
}

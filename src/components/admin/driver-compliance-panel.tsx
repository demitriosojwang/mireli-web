"use client";

import { useEffect, useState } from "react";
import { useAdminData } from "@/components/admin/use-admin-data";
import { api } from "@/lib/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { requirements } from "@/lib/driver/catalogue";
import { isRideService, SERVICE_LABELS } from "@/lib/ride-service";
import { BadgeCheck, Eye, EyeOff } from "lucide-react";

type Document = {
  id: string;
  type: string;
  state: string;
  scanState: string;
  mime: string;
  bytes: number;
  expiresAt: string | null;
  reviewReason: string | null;
  filePurgeAt: string | null;
  filePurgedAt: string | null;
};

export type DriverApplication = {
  id: string;
  version: number;
  status: string;
  reviewReason: string | null;
  driver: { name: string; phone: string; plate: string; cabType: string; capacity: number; rideService?: string };
  documents: Document[];
};

const DOC_STATE_STYLES: Record<string, string> = {
  approved: "bg-emerald-100 text-emerald-900 border-emerald-200",
  pending_review: "bg-amber-100 text-amber-900 border-amber-200",
  rejected: "bg-red-100 text-red-900 border-red-200",
};

function formatSize(bytes: number): string {
  if (!bytes) return "";
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function DocumentPreview({ id, mime }: { id: string; mime: string }) {
  const [open, setOpen] = useState(false);
  const [url, setUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => () => { if (url) URL.revokeObjectURL(url); }, [url]);

  async function toggle() {
    if (open) { setOpen(false); return; }
    setOpen(true);
    if (url) return;
    setBusy(true);
    setFailed(false);
    try {
      const response = await fetch(`/api/admin/driver-onboarding/documents/${id}`, { credentials: "same-origin" });
      if (!response.ok) throw new Error("read failed");
      setUrl(URL.createObjectURL(await response.blob()));
    } catch { setFailed(true); }
    finally { setBusy(false); }
  }

  return <div className="space-y-2">
    <Button size="sm" variant="outline" onClick={toggle} aria-expanded={open}>
      {open ? <><EyeOff className="h-3.5 w-3.5" /> Hide preview</> : <><Eye className="h-3.5 w-3.5" /> Preview document</>}
    </Button>
    {open && (busy ? <p className="text-sm text-muted-foreground">Loading preview…</p>
      : failed ? <p className="text-sm text-muted-foreground">Preview could not be loaded — use the download link instead.</p>
      : url ? (mime.startsWith("image/")
        ? <img src={url} alt="Document preview" className="max-h-[28rem] w-full rounded-lg border bg-muted/40 object-contain" />
        : mime === "application/pdf"
          ? <iframe src={url} title="Document preview" className="h-[28rem] w-full rounded-lg border bg-white" />
          : <p className="text-sm text-muted-foreground">No inline preview for this file type — use the download link instead.</p>)
        : null)}
  </div>;
}

function ReviewCard({ row, refresh }: { row: DriverApplication; refresh: () => Promise<unknown> }) {
  const [busy, setBusy] = useState(false);
  const [reason, setReason] = useState("");
  const [error, setError] = useState("");

  async function action(actionName: string, documentId?: string) {
    setBusy(true);
    setError("");
    try {
      await api("/api/admin/driver-onboarding", {
        method: "POST",
        body: { applicationId: row.id, expectedVersion: row.version, action: actionName, documentId, reason },
      });
      await refresh();
      setReason("");
    } catch (exception) {
      setError(exception instanceof Error ? exception.message : "Unable to save review.");
    } finally { setBusy(false); }
  }

  async function scan(id: string) {
    setBusy(true);
    setError("");
    try {
      await api(`/api/admin/driver-onboarding/documents/${id}`, { method: "POST" });
      await refresh();
    } catch (exception) {
      setError(exception instanceof Error ? exception.message : "Scanning unavailable.");
    } finally { setBusy(false); }
  }

  return <Card><CardContent className="space-y-4 p-4 sm:p-5">
    <div>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold">{row.driver.name}</h2>
        {row.status === "approved" && <span className="inline-flex items-center gap-1 text-xs font-medium text-sky-600">
          <BadgeCheck className="h-4 w-4 fill-sky-500 text-white" /> Verified
        </span>}
        <Badge variant="outline">{row.status.replaceAll("_", " ")}</Badge>
      </div>
      <p className="mt-0.5 text-sm text-muted-foreground">
        {row.driver.plate || "Vehicle details pending"} · {row.driver.cabType} · {row.driver.capacity} seats · {row.driver.phone}
      </p>
      <p className="mt-1 text-sm text-muted-foreground">
        Services: {isRideService(row.driver.rideService) ? SERVICE_LABELS[row.driver.rideService].map(service => service === "sgr" ? "SGR" : service === "airport" ? "Airport" : "City Ride").join(" · ") : "Not selected"}
      </p>
      {row.status === "approved" && <p className="mt-1 text-xs font-medium text-emerald-700">Driver roster status changes to active immediately on approval.</p>}
    </div>
    {row.reviewReason && <p className="text-sm">Last review: {row.reviewReason}</p>}
    {error && <p role="alert" className="text-sm text-red-700">{error}</p>}
    <label className="block text-sm">Reason or reviewer note<textarea className="mt-1 min-h-20 w-full rounded-lg border bg-background p-3" value={reason} onChange={event => setReason(event.target.value.slice(0, 500))} disabled={busy} /></label>
    <div className="grid gap-3 lg:grid-cols-2">{row.documents.map(document => {
      const requirement = requirements.find(item => item.id === document.type);
      const pending = document.state === "pending_review";
      const reviewing = pending && ["submitted", "approved"].includes(row.status);
      const fileAvailable = !document.filePurgedAt && (!document.filePurgeAt || Date.parse(document.filePurgeAt) > Date.now());
      return <div key={document.id} className="space-y-2 rounded-xl border p-3">
        <div className="flex flex-wrap items-center gap-2">
          <p className="font-medium">{requirement?.title ?? document.type.replaceAll("_", " ")}</p>
          <Badge variant="outline" className={DOC_STATE_STYLES[document.state] || ""}>{document.state.replaceAll("_", " ")}</Badge>
          {!requirement && <span className="text-xs font-normal text-muted-foreground">Previous checklist</span>}
        </div>
        <p className="text-xs text-muted-foreground">Scan: {document.scanState} · Expiry: {document.expiresAt?.slice(0, 10) || "Reviewer must verify applicability"}</p>
        {document.reviewReason && <p className="text-sm">{document.reviewReason}</p>}
        {fileAvailable ? <>
          <DocumentPreview id={document.id} mime={document.mime} />
          <a href={`/api/admin/driver-onboarding/documents/${document.id}`} className="block text-sm underline">Download private evidence{formatSize(document.bytes) ? ` (${formatSize(document.bytes)})` : ""}</a>
        </> : <p className="text-sm text-muted-foreground">{document.filePurgedAt ? "File deleted · verification record retained" : "File retention period ended"}</p>}
        {pending && fileAvailable && <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="outline" disabled={busy} onClick={() => scan(document.id)}>Run security scan</Button>
          <Button size="sm" disabled={busy || !reviewing || !["clean", "clean_demo"].includes(document.scanState)} onClick={() => action("approve_document", document.id)}>Approve document</Button>
          <Button size="sm" variant="outline" disabled={busy || !reviewing || reason.trim().length < 5} onClick={() => action("reject_document", document.id)}>Reject document</Button>
        </div>}
      </div>;
    })}</div>
    {!row.documents.length && <p className="text-sm text-muted-foreground">No submitted evidence yet.</p>}
    <div className="flex flex-wrap gap-2">
      <Button disabled={busy || row.status !== "submitted"} onClick={() => action("approve")}>Approve application</Button>
      <Button variant="outline" disabled={busy || reason.trim().length < 5} onClick={() => action("needs_changes")}>Request changes</Button>
      <Button variant="outline" disabled={busy || reason.trim().length < 5} onClick={() => action("suspend")}>Suspend new work</Button>
    </div>
    <p className="text-xs text-muted-foreground">The server checks every required document before approval. Suspension blocks new work; dispatch must handle active-trip safety separately.</p>
  </CardContent></Card>;
}

const QUEUE_GROUPS: { key: string; title: string; statuses: string[] }[] = [
  { key: "awaiting", title: "Awaiting review", statuses: ["submitted"] },
  { key: "progress", title: "In progress", statuses: ["draft", "changes_requested"] },
  { key: "approved", title: "Approved — verified drivers", statuses: ["approved"] },
  { key: "suspended", title: "Suspended", statuses: ["suspended"] },
];

export function DriverCompliancePanel({ onApplicationsUpdated }: { onApplicationsUpdated?: () => Promise<unknown> }) {
  const { data, error, refresh } = useAdminData<{ applications: DriverApplication[] }>("/api/admin/driver-onboarding");
  const refreshAll = async () => {
    await Promise.all([refresh(), onApplicationsUpdated?.()]);
  };
  const applications = data?.applications ?? [];
  const grouped = QUEUE_GROUPS.map(group => ({ ...group, rows: applications.filter(application => group.statuses.includes(application.status)) }));
  const ungrouped = applications.filter(application => !QUEUE_GROUPS.some(group => group.statuses.includes(application.status)));
  if (ungrouped.length) grouped.push({ key: "other", title: "Other", statuses: [], rows: ungrouped });
  const awaiting = grouped.find(group => group.key === "awaiting")?.rows.length ?? 0;

  return <div className="space-y-5">
    <div>
      <h2 className="text-lg font-semibold">Driver compliance</h2>
      <p className="mt-1 text-sm text-muted-foreground">Review driver identity, vehicle evidence and application status here. Approved drivers become active in the roster immediately.</p>
      {data && <div className="mt-3 flex flex-wrap gap-2">
        <Badge variant="outline" className={awaiting ? "bg-amber-100 text-amber-900 border-amber-200" : ""}>{awaiting} awaiting review</Badge>
        {grouped.filter(group => group.key !== "awaiting").map(group => <Badge key={group.key} variant="outline">{group.rows.length} {group.title.toLowerCase()}</Badge>)}
      </div>}
    </div>
    {error && <p role="alert">{error}</p>}
    {!data && !error && <p>Loading applications…</p>}
    {grouped.map(group => group.rows.length > 0 && <section key={group.key} className="space-y-3">
      <h3 className="text-sm font-semibold uppercase tracking-wide text-muted-foreground">{group.title} · {group.rows.length}</h3>
      {group.rows.map(row => <ReviewCard key={row.id} row={row} refresh={refreshAll} />)}
    </section>)}
    {data?.applications.length === 0 && <p>No driver applications yet.</p>}
  </div>;
}

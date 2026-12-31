"use client";

import { useCallback, useEffect, useState } from "react";
import { api, ApiError } from "@/lib/client";
import { Button } from "@/components/ui/button";
import { Star, MessageSquare, PhoneCall, Share2, XCircle, Send } from "lucide-react";

type Message = { id: string; senderRole: string; body: string; kind: string; createdAt: string };

function message(error: unknown, fallback: string) {
  return error instanceof ApiError ? error.message : error instanceof Error && error.message ? error.message : fallback;
}

/**
 * Post-booking controls for a paid City Ride: cancel before start, rate a
 * completed trip, masked chat/call with the driver, and a read-only share link.
 * Everything is submitted to the existing city-ride feature API.
 */
export function CityRideFeatures({
  bookingId,
  status,
  onChanged,
}: {
  bookingId: string;
  status: string;
  onChanged: () => void;
}) {
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [stars, setStars] = useState<number>(0);
  const [rated, setRated] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [chatOpen, setChatOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const [sharePath, setSharePath] = useState<string | null>(null);

  const cancellable = status === "confirmed" || status === "driver_assigned";
  const contactable = ["confirmed", "driver_assigned", "in_progress"].includes(status);
  const rateable = status === "completed";

  const loadMessages = useCallback(async () => {
    try {
      const result = await api<{ messages: Message[] }>(`/api/city-rides/bookings/${bookingId}/features?view=messages`);
      setMessages(result.messages);
    } catch {
      // The chat panel stays empty if messages cannot load.
    }
  }, [bookingId]);

  useEffect(() => {
    if (!chatOpen) return;
    const first = window.setTimeout(() => void loadMessages(), 0);
    const id = window.setInterval(() => void loadMessages(), 5000);
    return () => {
      window.clearTimeout(first);
      window.clearInterval(id);
    };
  }, [chatOpen, loadMessages]);

  async function run(action: string, body: Record<string, unknown>, done: string) {
    setBusy(action);
    setError(null);
    setNotice(null);
    try {
      await api(`/api/city-rides/bookings/${bookingId}/features`, { body: { action, ...body } });
      setNotice(done);
      return true;
    } catch (e) {
      setError(message(e, "That action could not be completed."));
      return false;
    } finally {
      setBusy(null);
    }
  }

  async function cancel() {
    if (!window.confirm("Cancel this ride? A paid ride cancelled before it starts is refunded in full.")) return;
    if (await run("cancel", {}, "Ride cancelled. A paid fare is refunded in full.")) onChanged();
  }

  async function rate(value: number) {
    if (await run("rate", { stars: value }, "Thanks — your rating was saved.")) {
      setStars(value);
      setRated(true);
      onChanged();
    }
  }

  async function send() {
    const text = draft.trim();
    if (!text) return;
    if (await run("message", { body: text }, "Message sent.")) {
      setDraft("");
      void loadMessages();
    }
  }

  async function call() {
    if (await run("call", {}, "Call request sent. Mireli will connect you without sharing your number.")) {
      void loadMessages();
    }
  }

  async function share() {
    setBusy("share");
    setError(null);
    try {
      const result = await api<{ path: string }>(`/api/city-rides/bookings/${bookingId}/share`, { body: {} });
      const url = `${window.location.origin}${result.path}`;
      setSharePath(url);
      if (navigator.clipboard?.writeText) await navigator.clipboard.writeText(url).catch(() => {});
      setNotice("Share link copied. It shows trip status and position only.");
    } catch (e) {
      setError(message(e, "Could not create a share link."));
    } finally {
      setBusy(null);
    }
  }

  if (!cancellable && !contactable && !rateable) return null;

  return (
    <div className="space-y-3 border-t border-border pt-3">
      {(notice || error) && (
        <p role={error ? "alert" : "status"} className={`text-xs ${error ? "text-destructive" : "text-primary"}`}>
          {error ?? notice}
        </p>
      )}

      {cancellable && (
        <Button type="button" variant="outline" className="min-h-11 w-full rounded-xl text-destructive" onClick={() => void cancel()} disabled={busy !== null}>
          <XCircle className="size-4" aria-hidden /> {busy === "cancel" ? "Cancelling…" : "Cancel ride"}
        </Button>
      )}

      {contactable && (
        <div className="grid grid-cols-2 gap-2">
          <Button type="button" variant="outline" className="min-h-11 rounded-xl" onClick={() => setChatOpen((open) => !open)}>
            <MessageSquare className="size-4" aria-hidden /> {chatOpen ? "Hide chat" : "Message"}
          </Button>
          <Button type="button" variant="outline" className="min-h-11 rounded-xl" onClick={() => void call()} disabled={busy !== null}>
            <PhoneCall className="size-4" aria-hidden /> {busy === "call" ? "Connecting…" : "Call driver"}
          </Button>
        </div>
      )}

      {chatOpen && (
        <div className="rounded-xl border bg-muted/40 p-3">
          <div className="max-h-56 space-y-2 overflow-y-auto">
            {messages.length === 0 && <p className="text-xs text-muted-foreground">No messages yet. Your numbers stay private.</p>}
            {messages.map((m) => (
              <p
                key={m.id}
                className={`w-fit max-w-[85%] rounded-xl px-3 py-1.5 text-xs ${m.senderRole === "passenger" ? "ml-auto bg-primary text-primary-foreground" : m.senderRole === "system" ? "mx-auto bg-background text-muted-foreground" : "bg-background"}`}
              >
                {m.body}
              </p>
            ))}
          </div>
          <div className="mt-2 flex gap-2">
            <input
              value={draft}
              onChange={(event) => setDraft(event.target.value)}
              onKeyDown={(event) => { if (event.key === "Enter") void send(); }}
              placeholder="Write a message"
              aria-label="Message the driver"
              className="min-w-0 flex-1 rounded-lg border px-2.5 py-1.5 text-sm"
            />
            <Button type="button" size="sm" onClick={() => void send()} disabled={busy !== null || !draft.trim()}>
              <Send className="size-4" aria-hidden /> Send
            </Button>
          </div>
        </div>
      )}

      {contactable && (
        <Button type="button" variant="outline" className="min-h-11 w-full rounded-xl" onClick={() => void share()} disabled={busy !== null}>
          <Share2 className="size-4" aria-hidden /> {busy === "share" ? "Creating link…" : "Share trip"}
        </Button>
      )}
      {sharePath && (
        <p className="break-all rounded-lg bg-muted px-2.5 py-1.5 font-mono text-[11px] text-muted-foreground">{sharePath}</p>
      )}

      {rateable && (
        <div className="rounded-xl border bg-card p-3">
          {rated ? (
            <p className="text-xs text-primary">You rated this ride {stars} of 5. Thank you.</p>
          ) : (
            <>
              <p className="text-xs font-semibold text-foreground">How was your ride?</p>
              <div className="mt-1.5 flex gap-1" role="group" aria-label="Rate this ride">
                {[1, 2, 3, 4, 5].map((value) => (
                  <button
                    key={value}
                    type="button"
                    onClick={() => void rate(value)}
                    disabled={busy !== null}
                    aria-label={`${value} star${value === 1 ? "" : "s"}`}
                    className="rounded p-1 transition-transform hover:scale-110 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary"
                  >
                    <Star className="size-6 text-amber-400" fill={value <= stars ? "currentColor" : "none"} aria-hidden />
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}

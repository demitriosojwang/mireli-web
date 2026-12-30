"use client";

import { useEffect, useRef, useState, type FormEvent } from "react";
import Image from "next/image";
import Link from "next/link";
import { ArrowLeft, ArrowRight, Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { api } from "@/lib/client";
import { cn } from "@/lib/utils";

type Step = "welcome" | "identifier" | "otp" | "profile";
type Mode = "signin" | "signup";
type ContactMethod = "phone" | "email";

function formatKePhone(value: string): string {
  const digits = value.replace(/\D/g, "").slice(0, 10);
  const m = digits.match(/^(\d{0,4})(\d{0,3})(\d{0,3})$/);
  if (!m) return digits;
  return [m[1], m[2], m[3]].filter(Boolean).join(" ");
}

const primaryButton = "h-13 w-full rounded-full bg-[#69dfb4] text-base font-semibold text-[#102635] hover:bg-[#87eac6] focus-visible:ring-[#b3f6df]";
const field = "h-12 rounded-xl border-[#4e6b7e] bg-[#1e394b] text-base text-white placeholder:text-[#a9bfcc] focus-visible:ring-[#69dfb4]";
const secondaryAction = "inline-flex min-h-11 items-center gap-2 rounded-md text-sm font-medium text-[#b7ebd9] hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#69dfb4]";

export function LoginScreen({ onDone }: { onDone: () => void }) {
  const [step, setStep] = useState<Step>("welcome");
  const [mode, setMode] = useState<Mode>("signin");
  const [method, setMethod] = useState<ContactMethod>("phone");
  const [identifier, setIdentifier] = useState("");
  const [code, setCode] = useState("");
  const [challengeId, setChallengeId] = useState("");
  const [demoCode, setDemoCode] = useState("");
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [needsPhone, setNeedsPhone] = useState(false);
  const [resendUntil, setResendUntil] = useState(0);
  const [resendSeconds, setResendSeconds] = useState(0);
  const [useEmailHint, setUseEmailHint] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const codeInput = useRef<HTMLInputElement>(null);
  const focusedStep = useRef<Step>("welcome");

  const welcome = step === "welcome";
  const isEmail = identifier.includes("@");
  const title = step === "identifier"
    ? mode === "signin" ? "Sign in" : "Create an account"
    : step === "otp" ? `Check your ${isEmail ? "email" : "phone"}` : "Finish setting up your account";

  useEffect(() => {
    if (step === focusedStep.current) return;
    focusedStep.current = step;
    if (step === "otp") codeInput.current?.focus({ preventScroll: true });
    else heading.current?.focus({ preventScroll: true });
  }, [step]);

  useEffect(() => {
    if (!resendUntil) return;
    const timer = window.setInterval(() => {
      const remaining = Math.max(0, Math.ceil((resendUntil - Date.now()) / 1000));
      setResendSeconds(remaining);
      if (!remaining) window.clearInterval(timer);
    }, 250);
    return () => window.clearInterval(timer);
  }, [resendUntil]);

  function chooseMode(nextMode: Mode) {
    setMode(nextMode);
    setStep("identifier");
    setError("");
  }

  function goBack() {
    setError("");
    setStep(step === "identifier" ? "welcome" : "identifier");
  }

  function sendCode() {
    return sendCodeFor(identifier);
  }

  async function sendCodeFor(rawContact: string) {
    const contact = rawContact.trim();
    const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contact);
    const phoneOk = /^\+?[0-9][0-9\s-]{7,17}$/.test(contact);
    if (!emailOk && !phoneOk) {
      setError("Enter a valid email address or mobile number.");
      return;
    }

    setBusy(true);
    setError("");
    try {
      // Send the full international number. The +254 prefix is shown as a
      // fixed chip, so the typed digits alone are not a complete number.
      const payloadContact = !contact.includes("@") && !contact.trim().startsWith("+")
        ? `+254${contact.replace(/\D/g, "").replace(/^254/, "").replace(/^0/, "")}`
        : contact;
      const result = await api<{ challengeId: string; cooldownSeconds: number; demoCode?: string; simulation?: boolean }>("/api/auth", {
        body: { step: "request", identifier: payloadContact },
      });
      setIdentifier(contact);
      setChallengeId(result.challengeId);
      setDemoCode(result.simulation ? result.demoCode ?? "" : "");
      setCode("");
      setName("");
      setPhone("");
      setResendSeconds(result.cooldownSeconds);
      setResendUntil(Date.now() + result.cooldownSeconds * 1000);
      setStep("otp");
      if (step === "otp") requestAnimationFrame(() => codeInput.current?.focus({ preventScroll: true }));
    } catch (cause) {
      // Email fallback: if phone delivery is unavailable, offer email instead.
      const message = cause instanceof Error ? cause.message : "The code could not be sent. Try again.";
      setError(message);
      if (method === "phone" && !contact.includes("@")) {
        setUseEmailHint(true);
      }
    } finally {
      setBusy(false);
    }
  }

  function acceptPastedCode(text: string) {
    const compact = text.trim().replace(/\s|-/g, "");
    const matches = text.match(/\b[0-9]{6}\b/g);
    const pastedCode = /^[0-9]{6}$/.test(compact) ? compact : matches?.length === 1 ? matches[0] : "";
    if (!pastedCode) {
      setError("Copy the six-digit code and paste it into the verification field.");
      codeInput.current?.focus();
      return;
    }
    setCode(pastedCode);
    setError("");
    codeInput.current?.focus();
  }

  async function pasteCode() {
    try {
      acceptPastedCode(await navigator.clipboard.readText());
    } catch {
      codeInput.current?.focus();
      setError("Use your keyboard or browser’s Paste command in the verification field.");
    }
  }

  async function verifyCode() {
    if (code.length !== 6 || !challengeId) {
      setError("Enter your six-digit code.");
      return;
    }
    if (step === "profile" && name.trim().length < 2) {
      setError("Enter your name.");
      return;
    }
    if (step === "profile" && needsPhone && phone.replace(/\D/g, "").length < 9) {
      setError("Enter your mobile number.");
      return;
    }

    setBusy(true);
    setError("");
    try {
      const result = await api<{ ok?: boolean; needsName?: boolean; needsPhone?: boolean }>("/api/auth", {
        body: { step: "verify", challengeId, code, name, phone },
      });
      if (result.needsName) {
        setNeedsPhone(Boolean(result.needsPhone));
        setStep("profile");
        return;
      }
      if (!result.ok) throw new Error("Sign-in could not be completed. Try again.");
      onDone();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Verification failed. Check your code and try again.");
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    if (step === "identifier") void sendCode();
    else void verifyCode();
  }

  return (
    <main className="relative isolate flex min-h-dvh flex-1 flex-col bg-[#102635] text-white md:flex-row">
      <div className={cn(
        "relative shrink-0 overflow-hidden bg-[#244456] md:flex-1",
        welcome ? "h-[52svh] min-h-64 md:h-auto" : "h-[30svh] min-h-44 md:h-auto",
      )}>
        <Image
          key={welcome ? "welcome" : "sign-in"}
          src={welcome ? "/passenger-welcome.webp" : "/passenger-sign-in.webp"}
          alt=""
          fill
          sizes="(min-width: 768px) 60vw, 100vw"
          loading="eager"
          className={cn("object-cover", welcome ? "object-[50%_39%] md:object-center" : "object-[50%_62%]")}
        />
        <div aria-hidden className="absolute inset-0 bg-linear-to-b from-[#102635]/55 via-transparent to-[#102635]/20" />
        <Link
          href="/"
          className="absolute left-5 top-[calc(env(safe-area-inset-top)+1rem)] inline-flex min-h-11 items-center gap-2 rounded-full bg-[#102635] px-4 text-sm font-medium text-white hover:bg-[#244456] focus-visible:outline-2 focus-visible:outline-[#69dfb4]"
        >
          <ArrowLeft className="size-4" aria-hidden /> Book a ride
        </Link>
      </div>

      <div className="relative -mt-6 flex flex-1 flex-col justify-center rounded-t-[2rem] bg-[#102635] px-6 pt-8 pb-[calc(env(safe-area-inset-bottom)+1.5rem)] md:mt-0 md:w-[min(46%,36rem)] md:flex-none md:rounded-none md:px-10 md:py-12">
        <div className={cn("mx-auto w-full max-w-sm", welcome && "text-center")}>
          {welcome ? (
            <>
              <h1 ref={heading} tabIndex={-1} className="text-4xl font-bold tracking-tight outline-none sm:text-5xl">
                <span className="text-[#69dfb4]">Mireli</span> Passenger
              </h1>
              <p className="mx-auto mt-3 max-w-[29ch] text-base leading-relaxed text-[#c1d1dc]">
                Book and track SGR transfers, airport rides and city rides across Kenya.
              </p>
              <div className="mt-7 grid gap-3">
                <Button type="button" className={primaryButton} onClick={() => chooseMode("signin")}>Sign in</Button>
                <Button type="button" className="h-13 w-full rounded-full bg-[#203d50] text-base font-semibold text-white hover:bg-[#2c4d61] focus-visible:ring-[#69dfb4]" onClick={() => chooseMode("signup")}>Create an account</Button>
              </div>
            </>
          ) : (
            <>
              <button type="button" onClick={goBack} disabled={busy} className={secondaryAction}>
                <ArrowLeft className="size-4" aria-hidden />
                {step === "identifier" ? "Back" : step === "otp" ? "Change contact" : "Use a different contact"}
              </button>
              <h1 ref={heading} tabIndex={-1} className="mt-2 text-3xl font-bold tracking-tight outline-none">{title}</h1>
              <p className="mt-2 break-words text-sm leading-relaxed text-[#c1d1dc]">
                {step === "identifier" && (method === "phone"
                  ? "Enter your Kenyan mobile number. We will text you a six-digit code."
                  : "Enter your email address. We will email you a six-digit code.")}
                {step === "otp" && <>Enter the six-digit code we sent to <strong className="font-semibold text-white">{identifier}</strong>.</>}
                {step === "profile" && (needsPhone ? "Add your name and mobile number for ride updates." : "Add your name for your ride bookings.")}
              </p>

              <form key={step} className="mt-6 space-y-4" onSubmit={submit} aria-busy={busy}>
                {step === "identifier" && (
                  <>
                    <div className="grid grid-cols-2 gap-2" role="group" aria-label="Sign-in method">
                      <Button type="button" onClick={() => { setMethod("phone"); setUseEmailHint(false); }} className={method === "phone" ? primaryButton : "h-11 w-full rounded-full bg-[#203d50] text-base font-semibold text-white hover:bg-[#2c4d61] focus-visible:ring-[#b3f6df]"} aria-pressed={method === "phone"}>
                        Continue with phone
                      </Button>
                      <Button type="button" onClick={() => { setMethod("email"); setUseEmailHint(false); }} className={method === "email" ? primaryButton : "h-11 w-full rounded-full bg-[#203d50] text-base font-semibold text-white hover:bg-[#2c4d61] focus-visible:ring-[#b3f6df]"} aria-pressed={method === "email"}>
                        Continue with email
                      </Button>
                    </div>
                    <div className="space-y-2">
                      <label htmlFor="login-identifier" className="block text-sm font-medium">{method === "phone" ? "Mobile number" : "Email address"}</label>
                      {method === "phone" ? (
                        <div className="flex gap-2">
                          <span className={cn(field, "flex h-12 w-20 shrink-0 items-center justify-center text-sm text-[#c1d1dc]")} aria-hidden="true">+254</span>
                          <Input id="login-identifier" type="tel" autoComplete="tel" autoCapitalize="none" spellCheck={false} placeholder="07XX XXX XXX" className={field} value={identifier} onChange={(event) => { setIdentifier(formatKePhone(event.target.value)); setError(""); }} disabled={busy} />
                        </div>
                      ) : (
                        <Input id="login-identifier" type="email" autoComplete="username" autoCapitalize="none" spellCheck={false} placeholder="you@example.com" className={field} value={identifier} onChange={(event) => { setIdentifier(event.target.value); setError(""); }} disabled={busy} />
                      )}
                    </div>
                    {useEmailHint && method === "phone" && (
                      <button type="button" onClick={() => { setMethod("email"); setIdentifier(""); setUseEmailHint(false); setError(""); }} className={secondaryAction}>
                        Phone code unavailable — use email instead
                      </button>
                    )}
                  </>
                )}
                {step === "otp" && (
                  <div className="space-y-2">
                    <label htmlFor="login-code" className="block text-sm font-medium">Verification code</label>
                    <div className="flex flex-wrap items-center gap-2">
                      <Input
                        ref={codeInput}
                        id="login-code"
                        name="one-time-code"
                        inputMode="numeric"
                        autoComplete="one-time-code"
                        aria-describedby="login-code-hint"
                        placeholder="000000"
                        className={cn(field, "min-w-34 flex-1 font-mono text-lg tracking-[0.35em]")}
                        value={code}
                        onChange={(event) => { setCode(event.target.value.replace(/\D/g, "").slice(0, 6)); setError(""); }}
                        onPaste={(event) => {
                          event.preventDefault();
                          acceptPastedCode(event.clipboardData.getData("text"));
                        }}
                        disabled={busy}
                      />
                      <button type="button" onClick={pasteCode} disabled={busy} className={cn(secondaryAction, "px-2")}>Paste code</button>
                    </div>
                    <p id="login-code-hint" className="text-xs text-[#c1d1dc]">
                      Tap a code suggested by your device, or paste the code here.
                    </p>
                    {demoCode && <p className="text-sm text-amber-200">Local demo code <strong>{demoCode}</strong></p>}
                  </div>
                )}
                {step === "profile" && (
                  <>
                    <div className="space-y-2">
                      <label htmlFor="login-name" className="block text-sm font-medium">Your name</label>
                      <Input id="login-name" autoComplete="name" maxLength={80} className={field} value={name} onChange={(event) => { setName(event.target.value); setError(""); }} disabled={busy} />
                    </div>
                    {needsPhone && (
                      <div className="space-y-2">
                        <label htmlFor="login-phone" className="block text-sm font-medium">Mobile number</label>
                        <Input id="login-phone" type="tel" autoComplete="tel" placeholder="07XX XXX XXX" className={field} value={phone} onChange={(event) => { setPhone(event.target.value); setError(""); }} disabled={busy} />
                      </div>
                    )}
                  </>
                )}
                {error && <p className="text-sm font-medium text-[#ffb9b9]" role="alert">{error}</p>}
                <Button type="submit" className={primaryButton} disabled={busy || (step === "otp" && code.length !== 6)}>
                  {busy && <Loader2 className="size-4 motion-safe:animate-spin" aria-hidden />}
                  {step === "identifier" ? "Send code" : step === "otp" ? "Verify code" : "Finish setup"}
                  {!busy && <ArrowRight className="size-4" aria-hidden />}
                </Button>
              </form>

              {step === "otp" && (
                <button type="button" disabled={busy || resendSeconds > 0} onClick={sendCode} className={cn(secondaryAction, "mt-2 disabled:text-[#a9bfcc]")}>
                  {resendSeconds > 0 ? `Resend in ${resendSeconds}s` : "Resend code"}
                </button>
              )}
            </>
          )}
        </div>
      </div>
    </main>
  );
}

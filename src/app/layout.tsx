import type { Metadata, Viewport } from "next";
import "maplibre-gl/dist/maplibre-gl.css";
import "./globals.css";
import { SwRegister } from "@/components/sw-register";
import { Toaster } from "@/components/ui/toaster";
import { FeedbackPanel } from "@/components/feedback-panel";
import { CookieConsent } from "@/components/cookie-consent";
import { isLocalDemoEnabled } from "@/lib/runtime-mode";
import { connection } from "next/server";

export const metadata: Metadata = {
  metadataBase: new URL(process.env.MIRELI_PUBLIC_ORIGIN?.replace(/\/$/, "") || "https://mireli.online"),
  title: "Mireli — Rides, SGR transfers and airport rides across Kenya",
  description:
    "Book SGR transfers, airport rides and city rides with Mireli anywhere in Kenya. Upfront prices, M-Pesa payment and verified drivers, countrywide.",
  keywords: ["Mireli", "Kenya", "SGR", "Madaraka Express", "Mombasa Terminus", "Nairobi", "city rides", "airport rides", "shared rides", "private cab"],
  icons: {
    icon: "/mireli-logo.jpeg",
    apple: "/icons/apple-touch-icon.png",
  },
  // iOS Home-Screen web app: launches full-screen like a native app instead of
  // inside a Safari tab, with the app's own status-bar styling.
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "Mi-Reli",
  },
  formatDetection: { telephone: false },
};

export const viewport: Viewport = {
  themeColor: "#0b6b5f",
  // viewport-fit=cover is what lets a Home-Screen PWA draw under the iPhone
  // notch and home indicator; the safe-area padding in globals.css keeps
  // content clear of both.
  viewportFit: "cover",
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  // Nonce-based CSP requires a fresh server render for every document request.
  await connection();
  return (
    <html lang="en" suppressHydrationWarning>
      <body
        className="font-sans antialiased bg-background text-foreground min-h-dvh flex flex-col"
      >
        {isLocalDemoEnabled() && <div role="status" className="bg-amber-100 px-4 py-2 text-center text-xs font-medium text-amber-950">LOCAL PREVIEW · Sample bookings and simulated payments · No transport service is booked</div>}
        {children}
        <Toaster />
        <FeedbackPanel />
        <CookieConsent />
        <SwRegister />
      </body>
    </html>
  );
}

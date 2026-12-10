import type { Metadata, Viewport } from "next";
import { Geist, Geist_Mono } from "next/font/google";
import "./globals.css";
import { Toaster } from "@/components/ui/toaster";
import { PWAInstallPrompt } from "@/components/feeder/PWAInstallPrompt";

const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
});

export const viewport: Viewport = {
  themeColor: "#003B73",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  userScalable: false,
};

export const metadata: Metadata = {
  title: "Mireli — SGR Feeder Cabs & Shuttles | Mombasa Terminus",
  description: "Book guaranteed connecting cabs and shuttles for the SGR Madaraka Express at Mombasa Terminus. Mireli connects passengers with pooled and private rides along the Kenya coast.",
  keywords: ["Mireli", "msafiri", "SGR", "Mombasa Terminus", "Madaraka Express", "Cab", "Shuttle", "Kenya", "Transport", "Likoni", "Diani", "Nyali"],
  authors: [{ name: "Mireli" }],
  manifest: "/manifest.webmanifest",
  appleWebApp: {
    capable: true,
    statusBarStyle: "default",
    title: "Mireli",
  },
  icons: {
    icon: "/mireli-logo.png",
    apple: "/mireli-logo.png",
  },
  openGraph: {
    title: "Mireli — SGR Feeder Cabs & Shuttles",
    description: "Guaranteed connecting rides for the Madaraka Express SGR train at Mombasa Terminus.",
    type: "website",
  },
};

export default function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  return (
    <html lang="en" suppressHydrationWarning>
      <body
        className={`${geistSans.variable} ${geistMono.variable} antialiased bg-background text-foreground`}
      >
        {children}
        <Toaster />
        <PWAInstallPrompt />
      </body>
    </html>
  );
}

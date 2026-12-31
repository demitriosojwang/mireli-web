import type { MetadataRoute } from "next";

// PWA install manifest. Chrome on Android requires 192px and 512px PNG icons,
// a standalone display mode, and a same-origin start_url that does not
// redirect — the icons under /public/icons are generated from
// public/mireli-logo.svg (see docs/PRODUCTION-READINESS.md).
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "Mireli — Rides, SGR transfers and airport rides across Kenya",
    short_name: "Mireli",
    description:
      "Book SGR transfers, airport rides and city rides with Mireli anywhere in Kenya. Upfront prices, M-Pesa payment and verified drivers, countrywide.",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "portrait",
    background_color: "#f7faf9",
    theme_color: "#0b6b5f",
    categories: ["travel", "navigation"],
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png" },
      {
        src: "/icons/icon-maskable-192.png",
        sizes: "192x192",
        type: "image/png",
        purpose: "maskable",
      },
      {
        src: "/icons/icon-maskable-512.png",
        sizes: "512x512",
        type: "image/png",
        purpose: "maskable",
      },
    ],
  };
}

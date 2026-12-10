import { MetadataRoute } from 'next';

export default function manifest(): MetadataRoute.Manifest {
  return {
    name: 'Mireli - SGR Feeder Cabs & Shuttles',
    short_name: 'Mireli',
    description: 'Guaranteed connecting cabs & shuttles for Kenya SGR Madaraka Express at Mombasa Terminus',
    start_url: '/',
    display: 'standalone',
    background_color: '#003B73',
    theme_color: '#003B73',
    orientation: 'portrait-primary',
    categories: ['travel', 'transportation', 'utilities'],
    icons: [
      {
        src: '/icon-192.png',
        sizes: '192x192',
        type: 'image/png',
        purpose: 'maskable',
      },
      {
        src: '/icon-512.png',
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: '/mireli-logo.png',
        sizes: '512x512',
        type: 'image/png',
      },
    ],
    shortcuts: [
      {
        name: 'Book SGR Ride',
        url: '/passenger',
        description: 'Book seat for Madaraka Express',
      },
      {
        name: 'Driver Cockpit',
        url: '/driver',
        description: 'Driver HUD and live trip manifest',
      },
      {
        name: 'Admin Console',
        url: '/admin',
        description: 'Fleet monitoring & dispatch',
      },
    ],
  };
}

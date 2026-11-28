import type { Metadata, Viewport } from 'next';
import './globals.css';
import './blue-theme.css';

export const metadata: Metadata = {
  title: 'Laundry Map | Local laundry, live',
  description: 'Book trusted laundry pickup and delivery across Karu, Mararaba, Nyanya, Nasarawa and Abuja.',
  manifest: '/manifest.json',
  applicationName: 'Laundry Map',
  icons: {
    icon: [
      { url: '/icon.svg', type: 'image/svg+xml' },
      { url: '/icon-192.png', sizes: '192x192', type: 'image/png' },
      { url: '/icon-512.png', sizes: '512x512', type: 'image/png' },
    ],
    apple: { url: '/apple-touch-icon.png', sizes: '180x180', type: 'image/png' },
  },
  appleWebApp: { capable: true, statusBarStyle: 'default', title: 'Laundry Map' },
};

export const viewport: Viewport = {
  themeColor: '#ffffff',
  width: 'device-width',
  initialScale: 1,
};

export default function RootLayout({ children }: Readonly<{ children: React.ReactNode }>) {
  return <html lang="en-NG"><body>{children}<script src="/register-sw.js" defer /></body></html>;
}
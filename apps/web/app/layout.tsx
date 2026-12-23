import type { Metadata, Viewport } from 'next';
import type { ReactNode } from 'react';
import { SiteFooter } from '@/components/layout/site-footer';
import { SiteHeader } from '@/components/layout/site-header';
import { PwaServiceWorkerRegister } from '@/components/pwa/pwa-controls';
import './globals.css';

export const viewport: Viewport = {
  themeColor: '#0b1120',
};

export const metadata: Metadata = {
  title: {
    default: 'Krikbuzz Live — Live Cricket Match Centre',
    template: '%s · Krikbuzz Live',
  },
  description:
    'Mobile-first cricket broadcasting centre with ball-by-ball scoreboards, over predictions, fan chat, and AI match insights.',
  manifest: '/manifest.json',
};

interface RootLayoutProps {
  readonly children: ReactNode;
}

export default function RootLayout({ children }: RootLayoutProps) {
  return (
    <html lang="en">
      <body className="flex min-h-screen flex-col bg-canvas text-ink-primary antialiased">
        <PwaServiceWorkerRegister />
        <a
          href="#main-content"
          className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-50 focus:rounded-lg focus:bg-accent focus:px-4 focus:py-2 focus:text-sm focus:font-semibold focus:text-accent-ink"
        >
          Skip to main content
        </a>
        <SiteHeader />
        <main id="main-content" className="flex-1">
          {children}
        </main>
        <SiteFooter />
      </body>
    </html>
  );
}

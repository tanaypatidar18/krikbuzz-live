import Link from 'next/link';
import { AUTH_NAV_ITEMS, PRIMARY_NAV_ITEMS } from '@/lib/navigation';
import { StatusBadge } from '@/components/ui';
import { BrandLogo } from './brand-logo';

export function SiteFooter() {
  return (
    <footer className="border-t border-line bg-surface/70">
      <div className="mx-auto max-w-7xl px-4 py-12 sm:px-6 lg:px-8">
        <div className="grid gap-10 md:grid-cols-12">
          <div className="space-y-4 md:col-span-5">
            <Link href="/" className="inline-flex rounded-md" aria-label="Krikbuzz Live home">
              <BrandLogo />
            </Link>
            <p className="max-w-sm text-sm leading-relaxed text-ink-muted">
              A mobile-first live cricket match centre engineered with Next.js App Router,
              TypeScript, WebSockets, Redis Pub/Sub, PostgreSQL, and Google Gemini AI.
            </p>
            <StatusBadge tone="neutral">Real Match Feed + Isolated Demo Mode</StatusBadge>
          </div>

          <div className="md:col-span-4">
            <h2 className="font-mono text-[11px] font-semibold tracking-[0.14em] text-ink-muted uppercase">
              Platform
            </h2>
            <ul className="mt-4 grid grid-cols-2 gap-x-4 gap-y-2.5">
              {PRIMARY_NAV_ITEMS.map((item) => (
                <li key={item.href}>
                  <Link
                    href={item.href}
                    className="text-sm text-ink-secondary transition-colors hover:text-accent"
                  >
                    {item.label}
                  </Link>
                </li>
              ))}
            </ul>
          </div>

          <div className="md:col-span-3">
            <h2 className="font-mono text-[11px] font-semibold tracking-[0.14em] text-ink-muted uppercase">
              Account &amp; Modes
            </h2>
            <ul className="mt-4 space-y-2.5">
              <li>
                <Link
                  href={AUTH_NAV_ITEMS.login.href}
                  className="text-sm text-ink-secondary transition-colors hover:text-accent"
                >
                  {AUTH_NAV_ITEMS.login.label}
                </Link>
              </li>
              <li>
                <Link
                  href={AUTH_NAV_ITEMS.signup.href}
                  className="text-sm text-ink-secondary transition-colors hover:text-accent"
                >
                  {AUTH_NAV_ITEMS.signup.label}
                </Link>
              </li>
              <li className="text-xs leading-relaxed text-ink-muted">
                Real matches require a configured external provider key. The local simulator is
                isolated strictly under Demo Mode (/match/demo).
              </li>
            </ul>
          </div>
        </div>

        <div className="mt-10 flex flex-col items-start justify-between gap-3 border-t border-line pt-6 text-xs text-ink-muted sm:flex-row sm:items-center">
          <p>© 2026 Krikbuzz Live. Built for technical evaluation.</p>
          <p className="font-mono">Stadium Dark UI · Next.js + TypeScript + Tailwind CSS</p>
        </div>
      </div>
    </footer>
  );
}

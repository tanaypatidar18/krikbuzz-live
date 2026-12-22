'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useEffect, useState } from 'react';
import { Menu, X } from 'lucide-react';
import { cn } from '@/lib/cn';
import { AUTH_NAV_ITEMS, PRIMARY_NAV_ITEMS, type NavItem } from '@/lib/navigation';
import { ButtonLink, IconButton, StatusBadge } from '@/components/ui';
import { BrandLogo } from './brand-logo';

function isNavItemActive(pathname: string, item: NavItem): boolean {
  if (item.href === '/') {
    return pathname === '/';
  }
  if (item.matchPrefix) {
    return pathname.startsWith(item.matchPrefix);
  }
  return pathname === item.href || pathname.startsWith(`${item.href}/`);
}

export function SiteHeader() {
  const pathname = usePathname();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMobileMenuOpen(false);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [mobileMenuOpen]);

  return (
    <header className="sticky top-0 z-40 border-b border-line bg-canvas/90 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-7xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
        <div className="flex min-w-0 items-center gap-6">
          <Link href="/" className="shrink-0 rounded-md" aria-label="Krikbuzz Live home">
            <BrandLogo />
          </Link>

          <nav aria-label="Primary navigation" className="hidden items-center gap-1 lg:flex">
            {PRIMARY_NAV_ITEMS.map((item) => {
              const active = isNavItemActive(pathname, item);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? 'page' : undefined}
                  className={cn(
                    'rounded-md px-3 py-2 text-sm font-medium whitespace-nowrap transition-colors duration-150',
                    active
                      ? 'bg-accent-soft text-accent'
                      : 'text-ink-secondary hover:bg-subtle/70 hover:text-ink-primary',
                  )}
                >
                  {item.label}
                </Link>
              );
            })}
          </nav>
        </div>

        <div className="hidden items-center gap-2.5 lg:flex">
          <Link
            href="/match/demo"
            className="rounded-md"
            aria-label="Open live demo match centre: MM 154 for 4"
          >
            <StatusBadge tone="live" dot pulse className="py-1">
              Demo Live · MM 154/4
            </StatusBadge>
          </Link>
          <span className="h-5 w-px bg-line" aria-hidden="true" />
          <ButtonLink href={AUTH_NAV_ITEMS.login.href} variant="ghost" size="sm">
            {AUTH_NAV_ITEMS.login.label}
          </ButtonLink>
          <ButtonLink href={AUTH_NAV_ITEMS.signup.href} variant="primary" size="sm">
            {AUTH_NAV_ITEMS.signup.label}
          </ButtonLink>
        </div>

        <div className="flex items-center gap-2 lg:hidden">
          <Link
            href="/match/demo"
            aria-label="Open live demo match centre"
            className="hidden sm:inline-flex"
          >
            <StatusBadge tone="live" dot pulse>
              Live Demo
            </StatusBadge>
          </Link>
          <IconButton
            label={mobileMenuOpen ? 'Close navigation menu' : 'Open navigation menu'}
            variant="secondary"
            size="sm"
            aria-expanded={mobileMenuOpen}
            aria-controls="mobile-nav-panel"
            onClick={() => setMobileMenuOpen((prev) => !prev)}
          >
            {mobileMenuOpen ? (
              <X className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Menu className="h-4 w-4" aria-hidden="true" />
            )}
          </IconButton>
        </div>
      </div>

      {mobileMenuOpen ? (
        <div id="mobile-nav-panel" className="border-t border-line bg-surface px-4 py-4 lg:hidden">
          <nav aria-label="Mobile navigation" className="space-y-1">
            {PRIMARY_NAV_ITEMS.map((item) => {
              const active = isNavItemActive(pathname, item);
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  aria-current={active ? 'page' : undefined}
                  onClick={() => setMobileMenuOpen(false)}
                  className={cn(
                    'flex h-11 items-center justify-between rounded-lg px-3.5 text-sm font-medium transition-colors',
                    active
                      ? 'bg-accent-soft text-accent'
                      : 'text-ink-secondary hover:bg-subtle hover:text-ink-primary',
                  )}
                >
                  <span>{item.label}</span>
                  {item.href === '/match/demo' ? (
                    <StatusBadge tone="live" dot pulse>
                      Demo
                    </StatusBadge>
                  ) : null}
                </Link>
              );
            })}
          </nav>

          <div className="mt-4 grid grid-cols-2 gap-2.5 border-t border-line pt-4">
            <ButtonLink
              href={AUTH_NAV_ITEMS.login.href}
              variant="secondary"
              size="md"
              onClick={() => setMobileMenuOpen(false)}
            >
              {AUTH_NAV_ITEMS.login.label}
            </ButtonLink>
            <ButtonLink
              href={AUTH_NAV_ITEMS.signup.href}
              variant="primary"
              size="md"
              onClick={() => setMobileMenuOpen(false)}
            >
              {AUTH_NAV_ITEMS.signup.label}
            </ButtonLink>
          </div>
        </div>
      ) : null}
    </header>
  );
}

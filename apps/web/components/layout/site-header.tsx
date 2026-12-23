'use client';

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { LogOut, Menu, Radio, User, X } from 'lucide-react';
import type { UserProfileResponse } from '@krikbuzz/shared';
import { fetchCurrentUser, logoutWithApi } from '@/lib/api/auth';
import { cn } from '@/lib/cn';
import { AUTH_NAV_ITEMS, PRIMARY_NAV_ITEMS, type NavItem } from '@/lib/navigation';
import { Button, ButtonLink, IconButton, StatusBadge } from '@/components/ui';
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
  const router = useRouter();
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [currentUser, setCurrentUser] = useState<UserProfileResponse | null>(null);
  const [loggingOut, setLoggingOut] = useState(false);

  useEffect(() => {
    let active = true;
    void fetchCurrentUser()
      .then((user) => {
        if (active) setCurrentUser(user);
      })
      .catch(() => {
        if (active) setCurrentUser(null);
      });
    return () => {
      active = false;
    };
  }, [pathname]);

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

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      await logoutWithApi();
      setCurrentUser(null);
      setMobileMenuOpen(false);
      router.push('/');
      router.refresh();
    } catch {
      // Keep current state on transient failure.
    } finally {
      setLoggingOut(false);
    }
  };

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
          <Link href="/" className="rounded-md" aria-label="Open live cricket scores">
            <StatusBadge tone="neutral" className="py-1">
              <span className="inline-flex items-center gap-1.5">
                <Radio className="h-3 w-3 text-accent" aria-hidden="true" />
                Live Scores
              </span>
            </StatusBadge>
          </Link>
          <span className="h-5 w-px bg-line" aria-hidden="true" />
          {currentUser ? (
            <div className="flex items-center gap-2">
              <span className="inline-flex items-center gap-1.5 rounded-md border border-line bg-surface px-2.5 py-1 text-xs font-medium text-ink-primary">
                <User className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
                {currentUser.name}
              </span>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                disabled={loggingOut}
                onClick={() => void handleLogout()}
                leftIcon={<LogOut className="h-3.5 w-3.5" aria-hidden="true" />}
              >
                Log out
              </Button>
            </div>
          ) : (
            <>
              <ButtonLink href={AUTH_NAV_ITEMS.login.href} variant="ghost" size="sm">
                {AUTH_NAV_ITEMS.login.label}
              </ButtonLink>
              <ButtonLink href={AUTH_NAV_ITEMS.signup.href} variant="primary" size="sm">
                {AUTH_NAV_ITEMS.signup.label}
              </ButtonLink>
            </>
          )}
        </div>

        <div className="flex items-center gap-2 lg:hidden">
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
                  {item.href === '/match/demo' ? <StatusBadge tone="demo">DEMO</StatusBadge> : null}
                </Link>
              );
            })}
          </nav>

          <div className="mt-4 border-t border-line pt-4">
            {currentUser ? (
              <div className="flex items-center justify-between gap-3">
                <span className="inline-flex items-center gap-2 text-sm font-medium text-ink-primary">
                  <User className="h-4 w-4 text-accent" aria-hidden="true" />
                  {currentUser.name}
                </span>
                <Button
                  type="button"
                  variant="secondary"
                  size="sm"
                  disabled={loggingOut}
                  onClick={() => void handleLogout()}
                  leftIcon={<LogOut className="h-3.5 w-3.5" aria-hidden="true" />}
                >
                  Log out
                </Button>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-2.5">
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
            )}
          </div>
        </div>
      ) : null}
    </header>
  );
}

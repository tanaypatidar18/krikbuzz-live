import type { ReactNode } from 'react';
import { ShieldCheck } from 'lucide-react';
import { BrandLogo } from '@/components/layout/brand-logo';
import { Card, StatusBadge } from '@/components/ui';

export interface AuthShellProps {
  readonly title: string;
  readonly description: string;
  readonly children: ReactNode;
  readonly footer: ReactNode;
}

export function AuthShell({ title, description, children, footer }: AuthShellProps) {
  return (
    <div className="mx-auto flex min-h-[calc(100vh-10rem)] max-w-md flex-col justify-center px-4 py-12 sm:px-6">
      <div className="mb-6 flex flex-col items-center gap-3 text-center">
        <BrandLogo />
        <StatusBadge tone="demo">Phase 2 UI · Auth Connects in Phase 3</StatusBadge>
      </div>

      <Card tone="elevated" className="p-6 sm:p-7">
        <div className="mb-6 space-y-1.5">
          <h1 className="text-xl font-bold tracking-tight text-ink-primary sm:text-2xl">{title}</h1>
          <p className="text-sm text-ink-secondary">{description}</p>
        </div>

        {children}

        <div className="mt-6 border-t border-line pt-5 text-center text-sm text-ink-secondary">
          {footer}
        </div>
      </Card>

      <p className="mt-4 flex items-center justify-center gap-1.5 text-center text-xs text-ink-muted">
        <ShieldCheck className="h-3.5 w-3.5 text-accent" aria-hidden="true" />
        Client validation only — no credentials are transmitted in Phase 2.
      </p>
    </div>
  );
}

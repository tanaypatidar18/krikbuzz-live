import { ArrowRight, PlayCircle } from 'lucide-react';
import { ButtonLink } from '@/components/ui';

export function CtaBand() {
  return (
    <section className="mx-auto max-w-7xl px-4 pb-16 sm:px-6 sm:pb-20 lg:px-8">
      <div className="flex flex-col items-start justify-between gap-6 rounded-xl border border-accent-border bg-elevated px-6 py-8 sm:px-10 sm:py-10 lg:flex-row lg:items-center">
        <div className="max-w-2xl space-y-2">
          <p className="font-mono text-[11px] font-semibold tracking-[0.16em] text-accent uppercase">
            Ready for Kickoff
          </p>
          <h2 className="text-2xl font-bold tracking-tight text-ink-primary sm:text-3xl">
            Experience the broadcast match centre now
          </h2>
          <p className="text-sm leading-relaxed text-ink-secondary sm:text-base">
            Explore the full Phase 2 Stadium Dark interface across Match Centre, Predictions,
            Leaderboard, Fan Zone, and Ask the Match.
          </p>
        </div>

        <div className="flex w-full flex-col gap-3 sm:w-auto sm:flex-row">
          <ButtonLink
            href="/match/demo"
            variant="primary"
            size="lg"
            leftIcon={<PlayCircle className="h-4.5 w-4.5" aria-hidden="true" />}
          >
            Open Live Match
          </ButtonLink>
          <ButtonLink
            href="/ask"
            variant="secondary"
            size="lg"
            rightIcon={<ArrowRight className="h-4 w-4" aria-hidden="true" />}
          >
            Try Ask the Match
          </ButtonLink>
        </div>
      </div>
    </section>
  );
}

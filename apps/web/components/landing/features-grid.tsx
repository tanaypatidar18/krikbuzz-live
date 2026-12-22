import Link from 'next/link';
import {
  Activity,
  ArrowUpRight,
  MessageSquareText,
  Mic,
  Sparkles,
  Target,
  Trophy,
} from 'lucide-react';
import { Card, SectionHeading, StatusBadge } from '@/components/ui';

const PLATFORM_FEATURES = [
  {
    title: 'Live ball-by-ball updates',
    description:
      'Broadcast-grade delivery stream with extras, wickets, run rates, and connection resilience.',
    href: '/match/demo',
    icon: Activity,
    tag: 'Match Centre',
  },
  {
    title: 'AI commentary',
    description:
      'Context-aware commentary cards positioned alongside every key boundary, wicket, and death over.',
    href: '/match/demo',
    icon: Sparkles,
    tag: 'Phase 8 Gemini',
  },
  {
    title: 'Match predictions',
    description:
      'Call the next over in three crisp buckets — 0–5, 6–10, or 11+ runs — before the lock timer hits zero.',
    href: '/predictions',
    icon: Target,
    tag: 'Arena',
  },
  {
    title: 'Fan chat',
    description:
      'Match-scoped conversation built with avatar initials, timestamps, and AI moderation status cues.',
    href: '/fan-zone',
    icon: MessageSquareText,
    tag: 'Community',
  },
  {
    title: 'Ask the Match',
    description:
      'Natural-language match Q&A with prompt chips and a reserved microphone trigger for voice queries.',
    href: '/ask',
    icon: Mic,
    tag: 'AI + Voice',
  },
  {
    title: 'Live leaderboard',
    description:
      'Track rank, points, streaks, and prediction accuracy with highlighted standing for your profile.',
    href: '/leaderboard',
    icon: Trophy,
    tag: 'Rankings',
  },
] as const;

export function FeaturesGrid() {
  return (
    <section id="features" className="border-t border-line bg-surface/40">
      <div className="mx-auto max-w-7xl px-4 py-14 sm:px-6 sm:py-20 lg:px-8">
        <SectionHeading
          eyebrow="Platform Features"
          title="Built for the pace of T20 cricket"
          description="Every screen in Krikbuzz Live is designed around low-latency match data, clean visual hierarchy, and mobile thumb reach."
        />

        <div className="mt-10 grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {PLATFORM_FEATURES.map((feature) => {
            const Icon = feature.icon;
            return (
              <Link key={feature.title} href={feature.href} className="group rounded-xl">
                <Card className="flex h-full flex-col justify-between p-5 transition-colors duration-150 group-hover:border-accent-border group-hover:bg-elevated/80">
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-2">
                      <span className="flex h-10 w-10 items-center justify-center rounded-lg border border-line-strong bg-elevated text-accent">
                        <Icon className="h-5 w-5" aria-hidden="true" />
                      </span>
                      <StatusBadge tone="demo">{feature.tag}</StatusBadge>
                    </div>
                    <div className="space-y-1.5">
                      <h3 className="text-base font-semibold text-ink-primary transition-colors group-hover:text-accent">
                        {feature.title}
                      </h3>
                      <p className="text-sm leading-relaxed text-ink-secondary">
                        {feature.description}
                      </p>
                    </div>
                  </div>
                  <span className="mt-5 inline-flex items-center gap-1 text-xs font-semibold text-ink-muted transition-colors group-hover:text-accent">
                    Preview screen
                    <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
                  </span>
                </Card>
              </Link>
            );
          })}
        </div>
      </div>
    </section>
  );
}

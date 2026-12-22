import { SectionHeading } from '@/components/ui';

const STEPS = [
  {
    step: '01',
    title: 'Enter the match centre',
    description:
      'Open any live fixture to track runs, wickets, overs, batting and bowling tables, and recent deliveries in one scannable layout.',
  },
  {
    step: '02',
    title: 'Predict & join the crowd',
    description:
      'Lock an over prediction bucket before delivery one, debate tactics in the moderated Fan Zone, and climb the match leaderboard.',
  },
  {
    step: '03',
    title: 'Ask the match anything',
    description:
      'Use AI commentary cards and grounded natural-language Q&A to surface top scorers, momentum swings, and over breakdowns instantly.',
  },
] as const;

export function HowItWorksSection() {
  return (
    <section className="mx-auto max-w-7xl px-4 py-14 sm:px-6 sm:py-20 lg:px-8">
      <SectionHeading
        eyebrow="How It Works"
        title="Three steps from toss to final ball"
        align="center"
      />

      <div className="mt-10 grid gap-5 md:grid-cols-3">
        {STEPS.map((item) => (
          <div key={item.step} className="rounded-xl border border-line bg-surface p-6">
            <p className="font-mono text-xs font-bold tracking-[0.16em] text-accent">
              STEP {item.step}
            </p>
            <h3 className="mt-3 text-lg font-semibold text-ink-primary">{item.title}</h3>
            <p className="mt-2 text-sm leading-relaxed text-ink-secondary">{item.description}</p>
          </div>
        ))}
      </div>
    </section>
  );
}

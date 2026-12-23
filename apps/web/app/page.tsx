import { CtaBand } from '@/components/landing/cta-band';
import { FeaturesGrid } from '@/components/landing/features-grid';
import { HowItWorksSection } from '@/components/landing/how-it-works';
import { LiveMatchesHub } from '@/components/landing/live-matches-hub';

export default function LandingPage() {
  return (
    <>
      <LiveMatchesHub />
      <FeaturesGrid />
      <HowItWorksSection />
      <CtaBand />
    </>
  );
}

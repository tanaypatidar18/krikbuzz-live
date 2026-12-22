import { CtaBand } from '@/components/landing/cta-band';
import { FeaturedMatchCard } from '@/components/landing/featured-match-card';
import { FeaturesGrid } from '@/components/landing/features-grid';
import { HeroSection } from '@/components/landing/hero-section';
import { HowItWorksSection } from '@/components/landing/how-it-works';

export default function LandingPage() {
  return (
    <>
      <HeroSection />
      <FeaturedMatchCard />
      <FeaturesGrid />
      <HowItWorksSection />
      <CtaBand />
    </>
  );
}

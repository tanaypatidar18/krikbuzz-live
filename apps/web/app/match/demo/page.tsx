import type { Metadata } from 'next';
import { MatchCentreView } from '@/components/match/match-centre-view';

export const metadata: Metadata = {
  title: 'Live Match Centre',
  description:
    'Stadium Dark live match centre preview with scoreboard, tables, deliveries, and AI commentary.',
};

export default function DemoMatchPage() {
  return <MatchCentreView />;
}

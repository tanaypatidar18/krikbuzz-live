import type { Metadata } from 'next';
import { LeaderboardView } from '@/components/leaderboard/leaderboard-view';

export const metadata: Metadata = {
  title: 'Leaderboard',
  description:
    'Match prediction rankings with highlighted current user, loading, and empty states.',
};

export default function LeaderboardPage() {
  return <LeaderboardView />;
}

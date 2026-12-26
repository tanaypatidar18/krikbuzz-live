import type { Metadata } from 'next';
import { AskMatchView } from '@/components/ask/ask-match-view';

export const metadata: Metadata = {
  title: 'Ask the Match',
  description:
    'Ask grounded questions about the live match using typed or voice input with optional spoken replies.',
};

export default function AskPage() {
  return <AskMatchView />;
}

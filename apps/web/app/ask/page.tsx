import type { Metadata } from 'next';
import { AskMatchView } from '@/components/ask/ask-match-view';

export const metadata: Metadata = {
  title: 'Ask the Match',
  description:
    'Conversational AI match assistant UI preview with suggested prompts and voice placeholder.',
};

export default function AskPage() {
  return <AskMatchView />;
}

import type { Metadata } from 'next';
import { PredictionsView } from '@/components/predictions/predictions-view';

export const metadata: Metadata = {
  title: 'Predictions Arena',
  description:
    'Preview over-level cricket run prediction buckets (0–5, 6–10, 11+) and locked states.',
};

export default function PredictionsPage() {
  return <PredictionsView />;
}

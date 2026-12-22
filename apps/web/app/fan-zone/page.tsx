import type { Metadata } from 'next';
import { FanZoneView } from '@/components/fan-zone/fan-zone-view';

export const metadata: Metadata = {
  title: 'Fan Zone',
  description: 'Match-scoped fan chat interface preview with online counter and moderation states.',
};

export default function FanZonePage() {
  return <FanZoneView />;
}

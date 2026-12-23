import { RealMatchCentreView } from '@/components/match/real-match-centre-view';

export default async function RealMatchPage({
  params,
}: {
  readonly params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  return <RealMatchCentreView providerMatchId={id} />;
}

import GameClient from '@/components/GameClient';
import { resultsMeta } from '@/lib/meta';

type P = { params: Promise<{ id: string; n: string }> };
export const dynamic = 'force-dynamic';
export async function generateMetadata({ params }: P) {
  const { id, n } = await params;
  return resultsMeta(id, Number(n));
}
export default async function Page({ params }: P) {
  const { id, n } = await params;
  return <GameClient gameId={id} resultsRound={Number(n)} />;
}

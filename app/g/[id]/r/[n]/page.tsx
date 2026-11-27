import GameClient from '@/components/GameClient';
import { roundMeta } from '@/lib/meta';

// Every round has its own URL so messaging apps fetch a fresh preview for each turn.
type P = { params: Promise<{ id: string; n: string }> };
export const dynamic = 'force-dynamic';
export async function generateMetadata({ params }: P) {
  const { id, n } = await params;
  return roundMeta(id, Number(n));
}
export default async function Page({ params }: P) {
  return <GameClient gameId={(await params).id} />;
}

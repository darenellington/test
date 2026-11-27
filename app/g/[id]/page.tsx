import GameClient from '@/components/GameClient';
import { inviteMeta } from '@/lib/meta';

type P = { params: Promise<{ id: string }> };
export const dynamic = 'force-dynamic';
export async function generateMetadata({ params }: P) {
  return inviteMeta((await params).id);
}
export default async function Page({ params }: P) {
  return <GameClient gameId={(await params).id} />;
}

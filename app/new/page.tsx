import CreateForm from '@/components/CreateForm';

export const metadata = { title: 'Start a game · Group Chaos' };

export default async function NewGame({ searchParams }: { searchParams: Promise<Record<string, string | undefined>> }) {
  const sp = await searchParams;
  return <CreateForm from={sp.from ?? null} />;
}

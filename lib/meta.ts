import type { Metadata } from 'next';
import { getGameMeta, getRoundMeta, getResults } from './engine';

// Link previews. NSFG previews never contain card text: lock screens and shared phones show them.
const img = (path: string, version: string) => ({ url: `${path}?v=${version}`, width: 1200, height: 630, alt: 'Group Chaos' });

function build(title: string, description: string, image: { url: string; width: number; height: number; alt: string }): Metadata {
  return {
    title,
    description,
    openGraph: { title, description, images: [image], siteName: 'Group Chaos', type: 'website' },
    twitter: { card: 'summary_large_image', title, description, images: [image.url] },
    robots: { index: false, follow: false },
  };
}

export async function inviteMeta(id: string): Promise<Metadata> {
  const g = await getGameMeta(id).catch(() => null);
  if (!g) return { title: 'Group Chaos' };
  return build(
    g.nsfg ? `${g.name} · Group Chaos · 18+` : `${g.name} · Group Chaos`,
    g.nsfg ? 'NSFG game. 18+. Tap to join.' : `Join ${g.name}. ${g.player_count} in so far. No app, no account.`,
    img(`/api/og/invite/${id}`, `${g.nsfg ? 'n' : 'd'}`),
  );
}

export async function roundMeta(id: string, n: number): Promise<Metadata> {
  const g = await getGameMeta(id).catch(() => null);
  const r = g ? await getRoundMeta(id, n).catch(() => null) : null;
  if (!g || !r) return inviteMeta(id);
  const count = `${r.played} of ${r.eligible_player_ids.length} played.`;
  // Version the image by prompt state so a judge-written prompt gets a fresh preview.
  const version = r.prompt_text ? 'p' : 'w';
  return build(
    g.nsfg ? `NSFG round waiting · ${g.name}` : `Round ${n} · ${g.name}`,
    g.nsfg ? `18+. Cards hidden until you tap. ${count}` : `Your turn. ${count}`,
    img(`/api/og/round/${id}/${n}`, version),
  );
}

export async function resultsMeta(id: string, n: number): Promise<Metadata> {
  const g = await getGameMeta(id).catch(() => null);
  const res = g ? await getResults(id, n).catch(() => null) : null;
  if (!g || !res) return roundMeta(id, n);
  const names = res.winners.map((w) => w.name).join(' and ') || 'Nobody';
  return build(
    g.nsfg ? `NSFG round ${n} results · ${g.name}` : `${names} won round ${n} · ${g.name}`,
    g.nsfg ? '18+. Cards hidden until you tap.' : 'See all the answers.',
    img(`/api/og/result/${id}/${n}`, 'done'),
  );
}

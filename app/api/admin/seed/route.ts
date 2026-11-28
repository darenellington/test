import clean from '@/data/decks/clean.json';
import nsfg from '@/data/decks/nsfg.json';
import { q } from '@/lib/db';
import { fail, ok } from '@/lib/api';

// Loads the starter decks into the database. Safe to rerun: existing cards are kept.
// POST /api/admin/seed with "Authorization: Bearer <ADMIN_KEY>".
export async function POST(req: Request) {
  const key = process.env.ADMIN_KEY;
  if (!key || key === 'change-me' || req.headers.get('authorization') !== `Bearer ${key}`) return new Response('unauthorized', { status: 401 });
  try {
    const out: Record<string, number> = {};
    for (const [deck, d] of [['clean', clean], ['nsfg', nsfg]] as const) {
      for (const [kind, list] of [['prompt', d.prompts], ['answer', d.answers]] as const) {
        const rows = await q<{ id: string }>(
          `insert into cards (deck, kind, text) select $1, $2, unnest($3::text[]) on conflict do nothing returning id`,
          [deck, kind, list],
        );
        out[`${deck}_${kind}_added`] = rows.length;
      }
    }
    const [total] = await q<{ n: number }>('select count(*)::int n from cards where group_id is null');
    return ok({ ...out, starter_cards_total: total.n });
  } catch (e) {
    return fail(e);
  }
}

// Loads the starter decks. Safe to rerun: existing cards are kept, new ones are added.
import { readFileSync } from 'node:fs';
import pg from 'pg';
const url = process.env.DATABASE_URL;
if (!url) { console.error('Set DATABASE_URL'); process.exit(1); }
const local = /localhost|127\.0\.0\.1/.test(url);
const c = new pg.Client({ connectionString: url, ssl: local ? undefined : { rejectUnauthorized: false } });
await c.connect();
for (const deck of ['clean', 'nsfg']) {
  const d = JSON.parse(readFileSync(new URL(`../data/decks/${deck}.json`, import.meta.url), 'utf8'));
  for (const [kind, list] of [['prompt', d.prompts], ['answer', d.answers]]) {
    const r = await c.query(
      `insert into gc.cards (deck, kind, text) select $1, $2, unnest($3::text[]) on conflict do nothing`,
      [deck, kind, list],
    );
    console.log(`${deck} ${kind}: ${list.length} in file, ${r.rowCount} added`);
  }
}
await c.end();

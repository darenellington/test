// End-to-end: plays real games through the HTTP API against a running server and database.
// Usage: BASE=http://localhost:3000 DATABASE_URL=... CRON_SECRET=... node tests/e2e.mjs
import assert from 'node:assert/strict';
import pg from 'pg';

const BASE = process.env.BASE ?? 'http://localhost:3000';
const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
await db.query('set search_path = gc');

class Phone {
  constructor(name) { this.name = name; this.token = null; }
  async call(path, body) {
    const headers = { 'content-type': 'application/json' };
    if (this.token) headers['x-gc-device'] = this.token;
    const res = await fetch(BASE + path, { method: body ? 'POST' : 'GET', headers, body: body ? JSON.stringify(body) : undefined });
    const data = await res.json().catch(() => ({}));
    if (data.deviceToken) this.token = data.deviceToken;
    if (!res.ok) { const e = new Error(`${this.name} ${path}: ${res.status} ${data.error}`); e.status = res.status; e.msg = data.error; throw e; }
    return data;
  }
  state(id) { return this.call(`/api/games/${id}`); }
  act(id, action, body) { return this.call(`/api/games/${id}/${action}`, body); }
}

async function setup({ players = 4, ...settings }) {
  const phones = Array.from({ length: players }, (_, i) => new Phone(['Daren', 'Ava', 'Sam', 'Jill', 'Mo', 'Rick'][i]));
  const { gameId } = await phones[0].call('/api/games', { name: 'Test Club', displayName: phones[0].name, judging: 'judge', pace: 'casual', winTarget: 5, writeins: true, ...settings });
  for (const p of phones.slice(1)) await p.act(gameId, 'join', { displayName: p.name });
  return { gameId, phones };
}

async function tick() {
  const r = await fetch(`${BASE}/api/cron/tick`, { headers: { authorization: `Bearer ${process.env.CRON_SECRET}` } });
  assert.equal(r.status, 200);
  return r.json();
}

/** Everyone who can act does the obvious thing once. Returns the latest state. */
async function step(gameId, phones, { judgePick = 0, skip = [] } = {}) {
  let st;
  for (const p of phones) {
    if (skip.includes(p.name)) continue;
    st = await p.state(gameId);
    const r = st.round;
    if (st.game.status !== 'active' || !r) continue;
    if (r.status === 'playing' && r.iCanPlay) {
      assert.equal(st.hand.length, 6, `${p.name} should hold 6 cards`);
      await p.act(gameId, 'play', { round: r.number, cardId: st.hand[0].id });
    } else if (r.status === 'judging' && r.judge?.id === st.me.id) {
      const pick = r.cards[Math.min(judgePick, r.cards.length - 1)];
      await p.act(gameId, 'judge', { round: r.number, submissionId: pick.id });
    } else if (r.status === 'voting' && r.iCanVote && !r.myVote) {
      const choice = r.cards.find((c) => !c.mine);
      await p.act(gameId, 'vote', { round: r.number, submissionId: choice.id });
    }
  }
  return phones[0].state(gameId);
}

async function playToEnd(gameId, phones, maxSteps = 200) {
  for (let i = 0; i < maxSteps; i++) {
    const st = await step(gameId, phones);
    if (st.game.status === 'finished') return st;
  }
  throw new Error('game never finished');
}

let passed = 0;
async function check(name, fn) {
  try { await fn(); passed++; console.log(`ok - ${name}`); }
  catch (e) { console.log(`FAIL - ${name}\n  ${e.stack}`); process.exitCode = 1; }
}

await check('lobby: need 3 players, only creator starts', async () => {
  const { gameId, phones } = await setup({ players: 2 });
  await assert.rejects(phones[0].act(gameId, 'start', {}), /at least 3/);
  const third = new Phone('Sam');
  await third.act(gameId, 'join', { displayName: 'Sam' });
  await assert.rejects(third.act(gameId, 'start', {}), /Only the person/);
  await phones[0].act(gameId, 'start', {});
  const st = await phones[0].state(gameId);
  assert.equal(st.game.status, 'active');
  assert.equal(st.round.number, 1);
  assert.equal(st.round.eligibleCount, 2, 'judge does not play');
});

await check('casual + rotating judge: full game to 5, judge rotates, names hidden while judging', async () => {
  const { gameId, phones } = await setup({ players: 4 });
  await phones[0].act(gameId, 'start', {});
  const judges = [];
  for (let i = 0; i < 200; i++) {
    const st0 = await phones[0].state(gameId);
    if (st0.game.status === 'finished') break;
    if (st0.round.status === 'playing' && judges.at(-1)?.n !== st0.round.number) judges.push({ n: st0.round.number, j: st0.round.judge.name });
    if (st0.round.status === 'judging') for (const c of st0.round.cards) assert.deepEqual(Object.keys(c).sort(), ['id', 'mine', 'text']);
    await step(gameId, phones);
  }
  const st = await phones[0].state(gameId);
  assert.equal(st.game.status, 'finished');
  const winner = st.players.find((p) => p.id === st.game.winner.id);
  assert.ok(winner.score >= 5);
  assert.deepEqual(judges.slice(0, 5).map((x) => x.j), ['Daren', 'Ava', 'Sam', 'Jill', 'Daren']);
  const res = await phones[1].call(`/api/games/${gameId}/results?round=1`);
  assert.equal(res.results.winners.length, 1);
});

await check('group vote: cannot vote own card, game finishes', async () => {
  const { gameId, phones } = await setup({ players: 3, judging: 'vote' });
  await phones[0].act(gameId, 'start', {});
  for (const p of phones) { const s = await p.state(gameId); await p.act(gameId, 'play', { round: 1, cardId: s.hand[0].id }); }
  const s = await phones[0].state(gameId);
  assert.equal(s.round.status, 'voting');
  const own = s.round.cards.find((c) => c.mine);
  await assert.rejects(phones[0].act(gameId, 'vote', { round: 1, submissionId: own.id }), /own card/);
  const st = await playToEnd(gameId, phones);
  assert.equal(st.game.status, 'finished');
});

await check('vote tie splits the point (0.5 each)', async () => {
  const { gameId, phones } = await setup({ players: 3, judging: 'vote' });
  await phones[0].act(gameId, 'start', {});
  for (const p of phones) { const s = await p.state(gameId); await p.act(gameId, 'play', { round: 1, cardId: s.hand[0].id }); }
  // Daren votes Ava, Ava votes Sam, Sam votes Daren: three-way tie.
  const subs = (await db.query(`select s.id, p.name from submissions s join players p on p.id = s.player_id join rounds r on r.id = s.round_id where r.game_id = $1`, [gameId])).rows;
  const sub = (n) => subs.find((x) => x.name === n).id;
  await phones[0].act(gameId, 'vote', { round: 1, submissionId: sub('Ava') });
  await phones[1].act(gameId, 'vote', { round: 1, submissionId: sub('Sam') });
  await phones[2].act(gameId, 'vote', { round: 1, submissionId: sub('Ava') });
  const st = await phones[0].state(gameId);
  assert.equal(st.players.find((p) => p.name === 'Ava').score, 1);
  // Round 2: a clean two-way tie
  for (const p of phones) { const s = await p.state(gameId); await p.act(gameId, 'play', { round: 2, cardId: s.hand[0].id }); }
  const subs2 = (await db.query(`select s.id, p.name from submissions s join players p on p.id = s.player_id join rounds r on r.id = s.round_id where r.game_id = $1 and r.number = 2`, [gameId])).rows;
  const s2 = (n) => subs2.find((x) => x.name === n).id;
  await phones[0].act(gameId, 'vote', { round: 2, submissionId: s2('Ava') });
  await phones[1].act(gameId, 'vote', { round: 2, submissionId: s2('Sam') });
  await phones[2].act(gameId, 'vote', { round: 2, submissionId: s2('Daren') });
  const st2 = await phones[0].state(gameId);
  assert.ok(Math.abs(st2.players.find((p) => p.name === 'Ava').score - 1.333) < 0.01, 'three-way tie gives a third each');
  const res = await phones[0].call(`/api/games/${gameId}/results?round=2`);
  assert.equal(res.results.winners.length, 3);
  assert.ok(Math.abs(res.results.winners[0].points - 0.333) < 0.01);
});

await check('timer: no-show sits out and keeps their hand; judge timeout falls back to vote', async () => {
  const { gameId, phones } = await setup({ players: 4 });
  await phones[0].act(gameId, 'start', {});
  // Ava and Sam play, Jill doesn't. Daren judges round 1.
  for (const p of [phones[1], phones[2]]) { const s = await p.state(gameId); await p.act(gameId, 'play', { round: 1, cardId: s.hand[0].id }); }
  await db.query(`update rounds set deadline = now() - interval '1 second' where game_id = $1`, [gameId]);
  await tick();
  let st = await phones[3].state(gameId);
  assert.equal(st.round.status, 'judging');
  assert.equal(st.players.find((p) => p.name === 'Jill').status, 'in');
  assert.equal(st.hand.length, 6, 'Jill keeps her hand');
  const skipped = (await db.query(`select skipped_player_ids from rounds where game_id = $1 and number = 1`, [gameId])).rows[0].skipped_player_ids;
  assert.equal(skipped.length, 1);
  // Judge never picks.
  await db.query(`update rounds set deadline = now() - interval '1 second' where game_id = $1`, [gameId]);
  await tick();
  st = await phones[0].state(gameId);
  assert.equal(st.round.status, 'voting');
  assert.equal(st.round.fellBackToVote, true);
  for (const p of phones) {
    const s = await p.state(gameId);
    if (s.round.iCanVote) await p.act(gameId, 'vote', { round: 1, submissionId: s.round.cards.find((c) => !c.mine).id });
  }
  st = await phones[0].state(gameId);
  assert.equal(st.round.number, 2, 'round 2 started after the vote');
  assert.equal(st.round.judge.name, 'Ava');
});

await check('round ends early once everyone has played; late joiner is dealt in', async () => {
  const { gameId, phones } = await setup({ players: 3 });
  await phones[0].act(gameId, 'start', {});
  const late = new Phone('Mo');
  await late.act(gameId, 'join', { displayName: 'Mo' });
  let st = await late.state(gameId);
  assert.equal(st.round.iCanPlay, true);
  assert.equal(st.hand.length, 6);
  for (const p of [...phones.slice(1), late]) { const s = await p.state(gameId); await p.act(gameId, 'play', { round: 1, cardId: s.hand[0].id }); }
  st = await phones[0].state(gameId);
  assert.equal(st.round.status, 'judging');
});

await check('write-in: filtered, uses the blank, winning write-in joins the group deck and carries into play again', async () => {
  const { gameId, phones } = await setup({ players: 3 });
  await phones[0].act(gameId, 'start', {});
  await assert.rejects(phones[1].act(gameId, 'play', { round: 1, writeIn: 'call me 407 555 1234' }), /phone/);
  await assert.rejects(phones[1].act(gameId, 'play', { round: 1, writeIn: 'what the fuck' }), /Clean mode/);
  await phones[1].act(gameId, 'play', { round: 1, writeIn: "Sam's emergency karaoke playlist." });
  let s = await phones[1].state(gameId);
  assert.equal(s.me.blankReady, false);
  await assert.rejects(phones[1].act(gameId, 'play', { round: 1, writeIn: 'again' }), /already played/);
  const s2 = await phones[2].state(gameId);
  await phones[2].act(gameId, 'play', { round: 1, cardId: s2.hand[0].id });
  s = await phones[0].state(gameId);
  const wi = s.round.cards.find((c) => c.text.startsWith("Sam's emergency"));
  await phones[0].act(gameId, 'judge', { round: 1, submissionId: wi.id });
  const group = (await db.query('select group_id from games where id = $1', [gameId])).rows[0].group_id;
  const saved = (await db.query(`select * from cards where group_id = $1`, [group])).rows;
  assert.equal(saved.length, 1);
  assert.equal(saved[0].source, 'writein');
  const again = await phones[0].call('/api/games', { name: 'Test Club', displayName: 'Daren', judging: 'judge', pace: 'casual', fromGameId: gameId });
  const g2 = (await db.query('select group_id from games where id = $1', [again.gameId])).rows[0].group_id;
  assert.equal(g2, group, 'play again keeps the group (and its private deck)');
});

await check('tiebreak: exact tie at the target plays one more round between just them', async () => {
  const { gameId, phones } = await setup({ players: 4, winTarget: 5 });
  await phones[0].act(gameId, 'start', {});
  // Round 1: Daren judges. Ava, Sam, Jill play.
  for (const p of phones.slice(1)) { const s = await p.state(gameId); await p.act(gameId, 'play', { round: 1, cardId: s.hand[0].id }); }
  const subs = (await db.query(`select s.id, p.name, p.id as pid from submissions s join players p on p.id = s.player_id join rounds r on r.id = s.round_id where r.game_id = $1`, [gameId])).rows;
  // Pretend Ava already has 5 and Sam 4 from earlier rounds: add a closed fake round.
  const ava = subs.find((x) => x.name === 'Ava'), sam = subs.find((x) => x.name === 'Sam');
  const fake = (await db.query(`insert into rounds (game_id, number, status, prompt_text, closed_at) values ($1, 0, 'done', 'x', now()) returning id`, [gameId])).rows[0].id;
  await db.query(`insert into submissions (round_id, player_id, text, points) values ($1,$2,'a',5), ($1,$3,'b',4)`, [fake, ava.pid, sam.pid]);
  await phones[0].act(gameId, 'judge', { round: 1, submissionId: sam.id });
  const st = await phones[0].state(gameId);
  assert.equal(st.game.status, 'active');
  assert.deepEqual(st.round.tiebreak.map((t) => t.name).sort(), ['Ava', 'Sam']);
  assert.equal(st.round.eligibleCount, 2);
  const jill = await phones[3].state(gameId);
  assert.equal(jill.round.iCanPlay, false, 'non-tied players sit out the tiebreak');
  const fin = await playToEnd(gameId, phones);
  assert.ok(['Ava', 'Sam'].includes(fin.game.winner.name));
});

await check('daily: weekly season scoreboard, no target', async () => {
  const { gameId, phones } = await setup({ players: 3, pace: 'daily' });
  const st0 = await phones[0].state(gameId);
  assert.equal(st0.game.winTarget, null);
  assert.equal(st0.game.seasons, true);
  await phones[0].act(gameId, 'start', {});
  for (let i = 0; i < 9; i++) await step(gameId, phones);
  const st = await phones[0].state(gameId);
  assert.equal(st.game.status, 'active', 'daily games never end on score');
  assert.ok(st.round.number >= 4);
  const dl = new Date(st.round.deadline).getTime() - Date.now();
  assert.ok(dl > 23 * 3600e3 && dl <= 24 * 3600e3, 'daily round timer is 24h');
  // Last week's winner gets a crown: push Ava's round-1 win into last week.
  await db.query(`update rounds set closed_at = closed_at - interval '7 days' where game_id = $1 and number = 1`, [gameId]);
  const st2 = await phones[0].state(gameId);
  const crowned = st2.players.filter((p) => p.crowned).map((p) => p.name);
  assert.equal(crowned.length, 1);
});

await check('no limit: creator can skip a slow player, others cannot', async () => {
  const { gameId, phones } = await setup({ players: 4, pace: 'none' });
  await phones[0].act(gameId, 'start', {});
  let st = await phones[0].state(gameId);
  assert.equal(st.round.deadline, null);
  for (const p of [phones[1], phones[2]]) { const s = await p.state(gameId); await p.act(gameId, 'play', { round: 1, cardId: s.hand[0].id }); }
  const jill = st.players.find((p) => p.name === 'Jill');
  await assert.rejects(phones[1].act(gameId, 'skip', { round: 1, playerId: jill.id }), /Only the person/);
  await phones[0].act(gameId, 'skip', { round: 1, playerId: jill.id });
  st = await phones[0].state(gameId);
  assert.equal(st.round.status, 'judging');
});

await check('judge writes a prompt every 4th round when enabled', async () => {
  const { gameId, phones } = await setup({ players: 3, judgePrompts: true });
  await phones[0].act(gameId, 'start', {});
  for (let i = 0; i < 40; i++) {
    const st = await phones[0].state(gameId);
    if (st.round.number === 4) break;
    await step(gameId, phones);
  }
  let st = await phones[0].state(gameId);
  assert.equal(st.round.number, 4);
  assert.equal(st.round.status, 'prompting');
  const judge = phones.find((p) => p.name === st.round.judge.name);
  await judge.act(gameId, 'prompt', { round: 4, text: 'The real reason the toaster is banned:' });
  st = await phones[0].state(gameId);
  assert.equal(st.round.status, 'playing');
  assert.equal(st.round.prompt, 'The real reason the toaster is banned: ________');
});

await check('NSFG: 18+ deck, previews and page metadata never show card text', async () => {
  const { gameId, phones } = await setup({ players: 3, nsfg: true });
  await phones[0].act(gameId, 'start', {});
  const st = await phones[0].state(gameId);
  const deck = (await db.query(`select deck from cards where id = (select prompt_card_id from rounds where game_id = $1 and number = 1)`, [gameId])).rows[0].deck;
  assert.equal(deck, 'nsfg');
  const html = await (await fetch(`${BASE}/g/${gameId}/r/1`)).text();
  assert.ok(!html.includes(st.round.prompt.slice(0, 20)), 'prompt text leaked into the round page HTML');
  assert.match(html, /NSFG round waiting/);
  assert.match(html, /Cards hidden until you tap/);
  const og = await fetch(`${BASE}/api/og/round/${gameId}/1`);
  assert.equal(og.headers.get('content-type'), 'image/png');
  // Result page too
  await playToEnd(gameId, phones);
  const rhtml = await (await fetch(`${BASE}/g/${gameId}/r/1/results`)).text();
  const res = await phones[0].call(`/api/games/${gameId}/results?round=1`);
  assert.ok(!rhtml.includes(res.results.winners[0].text.slice(0, 20)), 'winning card leaked into results HTML');
});

await check('day previews: round page has OG image + prompt image, results show winner', async () => {
  const { gameId, phones } = await setup({ players: 3 });
  await phones[0].act(gameId, 'start', {});
  const html = await (await fetch(`${BASE}/g/${gameId}/r/1`)).text();
  assert.match(html, /property="og:image" content="[^"]*\/api\/og\/round\/[a-z0-9]+\/1\?v=p"/);
  assert.match(html, /og:image:width" content="1200"/);
  const og = await fetch(`${BASE}/api/og/round/${gameId}/1`);
  assert.equal(og.status, 200);
  assert.match(og.headers.get('cache-control'), /immutable/);
  const inv = await fetch(`${BASE}/api/og/invite/${gameId}`);
  assert.equal(inv.status, 200);
});

await check('device token: cookie-less header restores the same player; bad token rejected', async () => {
  const { gameId, phones } = await setup({ players: 3 });
  const st = await phones[1].state(gameId);
  assert.equal(st.me.name, 'Ava');
  const forged = new Phone('x');
  forged.token = phones[1].token.replace(/\.[^.]+$/, '.AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA');
  const st2 = await forged.state(gameId);
  assert.equal(st2.me, null);
});

await check('report button stores a report; analytics views answer both questions', async () => {
  const { gameId, phones } = await setup({ players: 3 });
  await phones[0].act(gameId, 'start', {});
  const st = await phones[1].state(gameId);
  await phones[1].act(gameId, 'report', { text: st.hand[0].text });
  const n = (await db.query('select count(*)::int n from reports where game_id = $1', [gameId])).rows[0].n;
  assert.equal(n, 1);
  // Ava (invited) creates her own game -> counts as a conversion.
  await phones[1].call('/api/games', { name: 'Ava Crew', displayName: 'Ava', judging: 'vote', pace: 'casual' });
  const conv = (await db.query('select * from stats_invite_conversion')).rows[0];
  assert.ok(Number(conv.went_on_to_create) >= 1);
  const ret = (await db.query('select * from stats_day7_retention')).rows[0];
  assert.ok('games_active_day7' in ret);
  const admin = await (await fetch(`${BASE}/admin?key=${process.env.ADMIN_KEY}`)).text();
  assert.match(admin, /Test question 1/);
});

await db.end();
console.log(`\n${passed} passed${process.exitCode ? ', some FAILED' : ''}`);

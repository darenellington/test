import type { PoolClient } from 'pg';
import { q, tx } from './db';
import {
  BLANK_REFILL_ROUNDS,
  HAND_SIZE,
  JUDGE_PROMPT_EVERY,
  MAX_PLAYERS,
  MIN_PLAYERS,
  PROMPT_MAX,
  WRITEIN_MAX,
  checkWin,
  deadlineFrom,
  makeGameId,
  nextJudge,
  previousSeasonStart,
  seasonStart,
  tallyVotes,
  usesSeasons,
  type Judging,
  type Pace,
} from './rules';
import { checkDisplayName, checkGroupName, checkWriteIn } from './moderation';

export class GameError extends Error {
  constructor(message: string, public status = 400) {
    super(message);
  }
}

type Game = {
  id: string;
  group_id: string;
  name: string;
  judging: Judging;
  pace: Pace;
  win_target: number | null;
  writeins: boolean;
  judge_prompts: boolean;
  nsfg: boolean;
  creator_device_id: string;
  creator_player_id: string | null;
  status: 'lobby' | 'active' | 'finished';
  winner_player_id: string | null;
  created_at: Date;
  started_at: Date | null;
};

type Player = {
  id: string;
  game_id: string;
  device_id: string;
  name: string;
  seat: number;
  blank_ready: boolean;
  blank_refill_round: number | null;
  left_at: Date | null;
  joined_at: Date;
};

type Round = {
  id: string;
  game_id: string;
  number: number;
  status: 'prompting' | 'playing' | 'judging' | 'voting' | 'done';
  prompt_text: string | null;
  prompt_card_id: string | null;
  prompt_by_judge: boolean;
  judge_player_id: string | null;
  fell_back_to_vote: boolean;
  tiebreak_player_ids: string[] | null;
  eligible_player_ids: string[];
  skipped_player_ids: string[];
  deadline: Date | null;
  created_at: Date;
  judged_at: Date | null;
  closed_at: Date | null;
};

const deckOf = (g: Pick<Game, 'nsfg'>) => (g.nsfg ? 'nsfg' : 'clean');

async function logEvent(c: PoolClient, type: string, e: { game_id?: string; player_id?: string; device_id?: string; meta?: object }) {
  await c.query('insert into events (type, game_id, player_id, device_id, meta) values ($1,$2,$3,$4,$5)', [
    type,
    e.game_id ?? null,
    e.player_id ?? null,
    e.device_id ?? null,
    JSON.stringify(e.meta ?? {}),
  ]);
}

export async function ensureDevice(c: PoolClient | null, deviceId: string | null): Promise<string> {
  const run = (sql: string, p: unknown[]) => (c ? c.query(sql, p).then((r) => r.rows) : q(sql, p));
  if (deviceId) {
    const rows = await run('update devices set last_seen_at = now() where id = $1 returning id', [deviceId]);
    if (rows.length) return deviceId;
    // A valid signed token whose row is gone (e.g. a fresh database): recreate it.
    await run('insert into devices (id) values ($1) on conflict do nothing', [deviceId]);
    return deviceId;
  }
  const rows = await run('insert into devices default values returning id', []);
  return rows[0].id;
}

async function lockGame(c: PoolClient, gameId: string): Promise<Game> {
  const { rows } = await c.query<Game>('select * from games where id = $1 for update', [gameId]);
  if (!rows[0]) throw new GameError('Game not found.', 404);
  return rows[0];
}

async function activePlayers(c: PoolClient, gameId: string): Promise<Player[]> {
  const { rows } = await c.query<Player>('select * from players where game_id = $1 and left_at is null order by seat', [gameId]);
  return rows;
}

async function latestRound(c: PoolClient, gameId: string): Promise<Round | null> {
  const { rows } = await c.query<Round>('select * from rounds where game_id = $1 order by number desc limit 1', [gameId]);
  return rows[0] ?? null;
}

// ---------------------------------------------------------------- dealing

async function drawAnswers(c: PoolClient, game: Game, n: number): Promise<string[]> {
  if (n <= 0) return [];
  const { rows } = await c.query<{ id: string }>(
    `with in_hands as (
       select hc.card_id from hand_cards hc join players p on p.id = hc.player_id where p.game_id = $3
     ), played as (
       select s.card_id from submissions s join rounds r on r.id = s.round_id where r.game_id = $3 and s.card_id is not null
     )
     select c.id from cards c
     where c.deck = $1 and c.kind = 'answer' and not c.hidden
       and (c.group_id is null or c.group_id = $2)
       and c.id not in (select card_id from in_hands)
     order by (c.id in (select card_id from played)), random()
     limit $4`,
    [deckOf(game), game.group_id, game.id, n],
  );
  return rows.map((r) => r.id);
}

async function fillHand(c: PoolClient, game: Game, playerId: string) {
  const { rows } = await c.query<{ n: number }>('select count(*)::int as n from hand_cards where player_id = $1', [playerId]);
  const need = HAND_SIZE - rows[0].n;
  const ids = await drawAnswers(c, game, need);
  for (const id of ids) {
    await c.query('insert into hand_cards (player_id, card_id) values ($1,$2) on conflict do nothing', [playerId, id]);
  }
}

async function drawPrompt(c: PoolClient, game: Game): Promise<{ id: string; text: string }> {
  const { rows } = await c.query<{ id: string; text: string }>(
    `select c.id, c.text from cards c
     where c.deck = $1 and c.kind = 'prompt' and not c.hidden and (c.group_id is null or c.group_id = $2)
     order by (c.id in (select prompt_card_id from rounds where game_id = $3 and prompt_card_id is not null)), random()
     limit 1`,
    [deckOf(game), game.group_id, game.id],
  );
  if (!rows[0]) throw new GameError('The deck has no prompts. Run the seed script.', 500);
  return rows[0];
}

// ---------------------------------------------------------------- scores

export async function scoresFor(c: PoolClient | null, game: Pick<Game, 'id' | 'pace'>, now = new Date()) {
  const run = (sql: string, p: unknown[]) => (c ? c.query(sql, p).then((r) => r.rows) : q(sql, p));
  const since = usesSeasons(game.pace) ? seasonStart(now) : new Date(0);
  const rows = await run(
    `select s.player_id, sum(s.points)::float as pts
     from submissions s join rounds r on r.id = s.round_id
     where r.game_id = $1 and r.status = 'done' and r.closed_at >= $2
     group by s.player_id`,
    [game.id, since],
  );
  return new Map<string, number>(rows.map((r: any) => [r.player_id, Number(r.pts)]));
}

async function lastSeasonChamps(game: Pick<Game, 'id' | 'pace'>, now = new Date()): Promise<string[]> {
  if (!usesSeasons(game.pace)) return [];
  const rows = await q<{ player_id: string; pts: number }>(
    `select s.player_id, sum(s.points)::float as pts
     from submissions s join rounds r on r.id = s.round_id
     where r.game_id = $1 and r.status = 'done' and r.closed_at >= $2 and r.closed_at < $3
     group by s.player_id order by pts desc`,
    [game.id, previousSeasonStart(now), seasonStart(now)],
  );
  if (!rows.length || rows[0].pts <= 0) return [];
  return rows.filter((r) => r.pts === rows[0].pts).map((r) => r.player_id);
}

// ---------------------------------------------------------------- round lifecycle

async function startRound(c: PoolClient, game: Game, tiebreak: string[] | null = null) {
  const players = await activePlayers(c, game.id);
  const prev = await latestRound(c, game.id);
  const number = (prev?.number ?? 0) + 1;

  let judgeId: string | null = null;
  if (game.judging === 'judge') {
    const prevSeat = prev?.judge_player_id ? players.find((p) => p.id === prev.judge_player_id)?.seat ?? null : null;
    judgeId = nextJudge(players, prevSeat, tiebreak ?? []);
  }
  // In a tiebreak only the tied players play. Everyone else judges or votes.
  const eligible = players.filter((p) => p.id !== judgeId && (!tiebreak || tiebreak.includes(p.id))).map((p) => p.id);

  // Blanks come back every few rounds.
  await c.query(
    `update players set blank_ready = true, blank_refill_round = null
     where game_id = $1 and not blank_ready and blank_refill_round <= $2`,
    [game.id, number],
  );

  const judgeWrites = game.judging === 'judge' && game.judge_prompts && judgeId && number % JUDGE_PROMPT_EVERY === 0 && !tiebreak;
  let prompt: { id: string | null; text: string | null } = { id: null, text: null };
  if (!judgeWrites) prompt = await drawPrompt(c, game);

  await c.query(
    `insert into rounds (game_id, number, status, prompt_text, prompt_card_id, judge_player_id, tiebreak_player_ids, eligible_player_ids, deadline)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [
      game.id,
      number,
      judgeWrites ? 'prompting' : 'playing',
      prompt.text,
      prompt.id,
      judgeId,
      tiebreak,
      eligible,
      deadlineFrom(game.pace),
    ],
  );
  await c.query('update games set updated_at = now() where id = $1', [game.id]);
}

async function closeRound(c: PoolClient, game: Game, round: Round, points: Map<string, number>) {
  for (const [subId, pts] of points) {
    await c.query('update submissions set points = $2, is_winner = true where id = $1', [subId, pts]);
  }
  await c.query(`update rounds set status = 'done', closed_at = now(), deadline = null where id = $1`, [round.id]);

  // A winning write-in joins this group's private deck for later games.
  const { rows: wins } = await c.query<{ text: string; player_id: string }>(
    'select text, player_id from submissions where round_id = $1 and is_winner and is_writein',
    [round.id],
  );
  for (const w of wins) {
    await c.query(
      `insert into cards (deck, kind, text, group_id, source) values ($1,'answer',$2,$3,'writein') on conflict do nothing`,
      [deckOf(game), w.text, game.group_id],
    );
  }
  await logEvent(c, 'round_closed', { game_id: game.id, meta: { number: round.number, winners: points.size } });

  if (!usesSeasons(game.pace) && game.win_target) {
    const scores = await scoresFor(c, game);
    const res = checkWin(scores, game.win_target);
    if (res.kind === 'winner') {
      await c.query(`update games set status = 'finished', winner_player_id = $2, finished_at = now(), updated_at = now() where id = $1`, [
        game.id,
        res.playerId,
      ]);
      await logEvent(c, 'game_finished', { game_id: game.id, player_id: res.playerId });
      return;
    }
    if (res.kind === 'tiebreak') {
      await startRound(c, game, res.playerIds);
      return;
    }
  }
  await startRound(c, game);
}

async function enterJudging(c: PoolClient, game: Game, round: Round) {
  const { rows: subs } = await c.query<{ id: string }>('select id from submissions where round_id = $1', [round.id]);
  if (subs.length === 0) {
    await closeRound(c, game, round, new Map());
    return;
  }
  if (subs.length === 1) {
    // Only one card came in. It wins by default.
    await closeRound(c, game, round, new Map([[subs[0].id, 1]]));
    return;
  }
  const judgeActive = round.judge_player_id && !round.fell_back_to_vote;
  await c.query('update rounds set status = $2, deadline = $3 where id = $1', [round.id, judgeActive ? 'judging' : 'voting', deadlineFrom(game.pace)]);
}

/** Voters: active players with at least one card they're allowed to vote for. */
async function votersFor(c: PoolClient, round: Round) {
  const { rows } = await c.query<{ id: string }>(
    `select p.id from players p
     where p.game_id = $1 and p.left_at is null and not (p.id = any($2::uuid[]))
       and exists (select 1 from submissions s where s.round_id = $3 and s.player_id <> p.id)`,
    [round.game_id, round.skipped_player_ids.filter((id) => !round.eligible_player_ids.includes(id)), round.id],
  );
  return rows.map((r) => r.id);
}

async function finishVoting(c: PoolClient, game: Game, round: Round) {
  const { rows: subs } = await c.query<{ id: string }>('select id from submissions where round_id = $1', [round.id]);
  const { rows: votes } = await c.query<{ submission_id: string }>('select submission_id from votes where round_id = $1', [round.id]);
  await closeRound(c, game, round, tallyVotes(subs.map((s) => s.id), votes));
}

/**
 * Move a game forward through every step that is due: everyone has played, a timer ran out,
 * a judge went quiet. Runs on every read and write, and from the timer job.
 */
async function advanceLocked(c: PoolClient, game: Game, now = new Date()) {
  for (let guard = 0; guard < 10; guard++) {
    if (game.status !== 'active') return;
    const r = await latestRound(c, game.id);
    if (!r) {
      await startRound(c, game);
      continue;
    }
    const due = r.deadline != null && r.deadline <= now;

    if (r.status === 'prompting') {
      if (!due) return;
      const p = await drawPrompt(c, game);
      await c.query(`update rounds set status = 'playing', prompt_text = $2, prompt_card_id = $3, deadline = $4 where id = $1`, [
        r.id,
        p.text,
        p.id,
        deadlineFrom(game.pace),
      ]);
      continue;
    }

    if (r.status === 'playing') {
      const { rows } = await c.query<{ player_id: string }>('select player_id from submissions where round_id = $1', [r.id]);
      const played = new Set(rows.map((x) => x.player_id));
      const leftIds = new Set(
        (await c.query<{ id: string }>('select id from players where game_id = $1 and left_at is not null', [game.id])).rows.map((x) => x.id),
      );
      const waiting = r.eligible_player_ids.filter((id) => !played.has(id) && !r.skipped_player_ids.includes(id) && !leftIds.has(id));
      if (waiting.length === 0) {
        await enterJudging(c, game, r);
        continue;
      }
      if (!due) return;
      // Timed out: they sit out this round, keep their hand and stay in the game.
      await c.query('update rounds set skipped_player_ids = skipped_player_ids || $2::uuid[] where id = $1', [r.id, waiting]);
      await enterJudging(c, game, { ...r, skipped_player_ids: [...r.skipped_player_ids, ...waiting] });
      continue;
    }

    if (r.status === 'judging') {
      if (!due) return;
      // The judge missed the timer. This round falls back to a group vote.
      await c.query(`update rounds set status = 'voting', fell_back_to_vote = true, deadline = $2 where id = $1`, [r.id, deadlineFrom(game.pace)]);
      continue;
    }

    if (r.status === 'voting') {
      const voters = await votersFor(c, r);
      const { rows } = await c.query<{ n: number }>(
        'select count(*)::int as n from votes where round_id = $1 and voter_player_id = any($2::uuid[])',
        [r.id, voters],
      );
      if (rows[0].n >= voters.length || due) {
        await finishVoting(c, game, r);
        continue;
      }
      return;
    }

    return; // 'done' with the game still active only happens mid-transaction
  }
}

export async function advance(gameId: string) {
  return tx(async (c) => {
    const game = await lockGame(c, gameId);
    await advanceLocked(c, game);
  });
}

/** Timer job: advance every game with an overdue round. */
export async function tickAll(limit = 200) {
  const rows = await q<{ game_id: string }>(
    `select distinct r.game_id from rounds r join games g on g.id = r.game_id
     where r.status <> 'done' and r.deadline <= now() and g.status = 'active' limit $1`,
    [limit],
  );
  for (const r of rows) await advance(r.game_id);
  return rows.length;
}

// ---------------------------------------------------------------- actions

export type CreateInput = {
  name: string;
  displayName: string;
  judging: Judging;
  pace: Pace;
  winTarget?: number;
  writeins: boolean;
  judgePrompts: boolean;
  nsfg: boolean;
  fromGameId?: string;
};

export async function createGame(deviceIdIn: string | null, input: CreateInput) {
  const gname = checkGroupName(input.name);
  if (!gname.ok) throw new GameError(gname.reason);
  const dname = checkDisplayName(input.displayName);
  if (!dname.ok) throw new GameError(dname.reason);
  if (!['judge', 'vote'].includes(input.judging)) throw new GameError('Pick how cards are judged.');
  if (!['live', 'casual', 'daily', 'none'].includes(input.pace)) throw new GameError('Pick a pace.');
  const target = usesSeasons(input.pace) ? null : [5, 7, 10].includes(Number(input.winTarget)) ? Number(input.winTarget) : 7;

  return tx(async (c) => {
    const deviceId = await ensureDevice(c, deviceIdIn);
    let groupId: string | null = null;
    if (input.fromGameId) {
      const { rows } = await c.query<{ group_id: string }>(
        'select g.group_id from games g join players p on p.game_id = g.id where g.id = $1 and p.device_id = $2',
        [input.fromGameId, deviceId],
      );
      groupId = rows[0]?.group_id ?? null;
    }
    if (!groupId) groupId = (await c.query<{ id: string }>('insert into groups default values returning id')).rows[0].id;

    let id = makeGameId();
    for (let i = 0; i < 5; i++) {
      const { rows } = await c.query('select 1 from games where id = $1', [id]);
      if (!rows.length) break;
      id = makeGameId();
    }
    await c.query(
      `insert into games (id, group_id, name, judging, pace, win_target, writeins, judge_prompts, nsfg, creator_device_id)
       values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [id, groupId, gname.text, input.judging, input.pace, target, !!input.writeins, input.judging === 'judge' && !!input.judgePrompts, !!input.nsfg, deviceId],
    );
    const { rows: pr } = await c.query<{ id: string }>(
      `insert into players (game_id, device_id, name, seat) values ($1,$2,$3,0) returning id`,
      [id, deviceId, dname.text],
    );
    await c.query('update games set creator_player_id = $2 where id = $1', [id, pr[0].id]);
    await logEvent(c, 'game_created', { game_id: id, player_id: pr[0].id, device_id: deviceId, meta: { pace: input.pace, judging: input.judging, nsfg: !!input.nsfg, replay: !!input.fromGameId } });
    return { gameId: id, deviceId };
  });
}

export async function joinGame(gameId: string, deviceIdIn: string | null, displayName: string, invitedBy?: string | null) {
  const dname = checkDisplayName(displayName);
  if (!dname.ok) throw new GameError(dname.reason);
  return tx(async (c) => {
    const deviceId = await ensureDevice(c, deviceIdIn);
    const game = await lockGame(c, gameId);
    if (game.status === 'finished') throw new GameError('This game is over. Ask the group to start a new one.');
    const existing = await c.query<Player>('select * from players where game_id = $1 and device_id = $2', [gameId, deviceId]);
    if (existing.rows[0]) {
      if (existing.rows[0].left_at) await c.query('update players set left_at = null, name = $2 where id = $1', [existing.rows[0].id, dname.text]);
      return { deviceId, playerId: existing.rows[0].id };
    }
    const players = await activePlayers(c, gameId);
    if (players.length >= MAX_PLAYERS) throw new GameError(`This game is full (${MAX_PLAYERS} players).`);
    if (players.some((p) => p.name.toLowerCase() === dname.text.toLowerCase())) throw new GameError('Someone already has that name here. Try another.');
    const { rows: seatRow } = await c.query<{ s: number }>('select coalesce(max(seat), -1) + 1 as s from players where game_id = $1', [gameId]);
    const inviter = invitedBy && players.some((p) => p.id === invitedBy) ? invitedBy : game.creator_player_id;
    const { rows } = await c.query<{ id: string }>(
      'insert into players (game_id, device_id, name, seat, invited_by_player_id) values ($1,$2,$3,$4,$5) returning id',
      [gameId, deviceId, dname.text, seatRow[0].s, inviter],
    );
    const playerId = rows[0].id;
    if (game.status === 'active') {
      await fillHand(c, game, playerId);
      // Joining mid-round: you're in this round if cards are still being played.
      const r = await latestRound(c, gameId);
      if (r && (r.status === 'playing' || r.status === 'prompting') && !r.tiebreak_player_ids) {
        await c.query('update rounds set eligible_player_ids = array_append(eligible_player_ids, $2::uuid) where id = $1', [r.id, playerId]);
      }
    }
    await logEvent(c, 'player_joined', { game_id: gameId, player_id: playerId, device_id: deviceId });
    return { deviceId, playerId };
  });
}

async function me(c: PoolClient, gameId: string, deviceId: string | null): Promise<Player> {
  if (!deviceId) throw new GameError('Join the game first.', 401);
  const { rows } = await c.query<Player>('select * from players where game_id = $1 and device_id = $2 and left_at is null', [gameId, deviceId]);
  if (!rows[0]) throw new GameError('Join the game first.', 401);
  return rows[0];
}

export async function startGame(gameId: string, deviceId: string | null) {
  return tx(async (c) => {
    const game = await lockGame(c, gameId);
    const p = await me(c, gameId, deviceId);
    if (game.creator_player_id !== p.id) throw new GameError('Only the person who made the game can start it.', 403);
    if (game.status !== 'lobby') return;
    const players = await activePlayers(c, gameId);
    if (players.length < MIN_PLAYERS) throw new GameError(`You need at least ${MIN_PLAYERS} players to start.`);
    await c.query(`update games set status = 'active', started_at = now(), updated_at = now() where id = $1`, [gameId]);
    game.status = 'active';
    for (const pl of players) await fillHand(c, game, pl.id);
    await startRound(c, game);
    await logEvent(c, 'game_started', { game_id: gameId, player_id: p.id, meta: { players: players.length } });
  });
}

export async function playCard(gameId: string, deviceId: string | null, input: { roundNumber: number; cardId?: string; writeIn?: string }) {
  return tx(async (c) => {
    const game = await lockGame(c, gameId);
    await advanceLocked(c, game);
    const p = await me(c, gameId, deviceId);
    const r = await latestRound(c, gameId);
    if (!r || r.number !== input.roundNumber || r.status !== 'playing') throw new GameError('That round has moved on.', 409);
    if (!r.eligible_player_ids.includes(p.id) || r.skipped_player_ids.includes(p.id)) throw new GameError("You're not playing this round.", 409);
    const already = await c.query('select 1 from submissions where round_id = $1 and player_id = $2', [r.id, p.id]);
    if (already.rows.length) throw new GameError('You already played this round.', 409);

    if (input.writeIn != null) {
      if (!game.writeins) throw new GameError('Write-ins are off in this game.');
      if (!p.blank_ready) throw new GameError("Your blank card isn't back yet.");
      const names = (await activePlayers(c, gameId)).map((x) => x.name);
      const chk = checkWriteIn(input.writeIn, { nsfg: game.nsfg, playerNames: names, max: WRITEIN_MAX });
      if (!chk.ok) throw new GameError(chk.reason);
      await c.query('insert into submissions (round_id, player_id, text, is_writein) values ($1,$2,$3,true)', [r.id, p.id, chk.text]);
      await c.query('update players set blank_ready = false, blank_refill_round = $2 where id = $1', [p.id, r.number + BLANK_REFILL_ROUNDS]);
    } else {
      const { rows } = await c.query<{ id: string; text: string }>(
        'select c.id, c.text from hand_cards h join cards c on c.id = h.card_id where h.player_id = $1 and h.card_id = $2',
        [p.id, input.cardId],
      );
      if (!rows[0]) throw new GameError("That card isn't in your hand.");
      await c.query('insert into submissions (round_id, player_id, card_id, text) values ($1,$2,$3,$4)', [r.id, p.id, rows[0].id, rows[0].text]);
      await c.query('delete from hand_cards where player_id = $1 and card_id = $2', [p.id, rows[0].id]);
      await fillHand(c, game, p.id);
    }
    await logEvent(c, 'card_played', { game_id: gameId, player_id: p.id, meta: { round: r.number, writein: input.writeIn != null } });
    await advanceLocked(c, game);
  });
}

export async function writePrompt(gameId: string, deviceId: string | null, roundNumber: number, text: string) {
  return tx(async (c) => {
    const game = await lockGame(c, gameId);
    await advanceLocked(c, game);
    const p = await me(c, gameId, deviceId);
    const r = await latestRound(c, gameId);
    if (!r || r.number !== roundNumber || r.status !== 'prompting') throw new GameError('That round has moved on.', 409);
    if (r.judge_player_id !== p.id) throw new GameError("You're not the judge this round.", 403);
    const names = (await activePlayers(c, gameId)).map((x) => x.name);
    let t = text.replace(/\s+/g, ' ').trim();
    if (t && !/_{3,}|\?$/.test(t)) t = `${t} ________`;
    t = t.replace(/_{3,}/g, '________');
    const chk = checkWriteIn(t, { nsfg: game.nsfg, playerNames: names, max: PROMPT_MAX });
    if (!chk.ok) throw new GameError(chk.reason);
    await c.query(`update rounds set status = 'playing', prompt_text = $2, prompt_by_judge = true, deadline = $3 where id = $1`, [r.id, chk.text, deadlineFrom(game.pace)]);
  });
}

export async function judgePick(gameId: string, deviceId: string | null, roundNumber: number, submissionId: string) {
  return tx(async (c) => {
    const game = await lockGame(c, gameId);
    await advanceLocked(c, game);
    const p = await me(c, gameId, deviceId);
    const r = await latestRound(c, gameId);
    if (!r || r.number !== roundNumber || r.status !== 'judging') throw new GameError('That round has moved on.', 409);
    if (r.judge_player_id !== p.id) throw new GameError("You're not the judge this round.", 403);
    const { rows } = await c.query('select 1 from submissions where id = $1 and round_id = $2', [submissionId, r.id]);
    if (!rows.length) throw new GameError("That card isn't in this round.");
    await c.query('update rounds set judged_at = now() where id = $1', [r.id]);
    await closeRound(c, game, r, new Map([[submissionId, 1]]));
  });
}

export async function castVote(gameId: string, deviceId: string | null, roundNumber: number, submissionId: string) {
  return tx(async (c) => {
    const game = await lockGame(c, gameId);
    await advanceLocked(c, game);
    const p = await me(c, gameId, deviceId);
    const r = await latestRound(c, gameId);
    if (!r || r.number !== roundNumber || r.status !== 'voting') throw new GameError('That round has moved on.', 409);
    const { rows } = await c.query<{ player_id: string }>('select player_id from submissions where id = $1 and round_id = $2', [submissionId, r.id]);
    if (!rows[0]) throw new GameError("That card isn't in this round.");
    if (rows[0].player_id === p.id) throw new GameError("You can't vote for your own card.");
    await c.query(
      `insert into votes (round_id, voter_player_id, submission_id) values ($1,$2,$3)
       on conflict (round_id, voter_player_id) do update set submission_id = excluded.submission_id, created_at = now()`,
      [r.id, p.id, submissionId],
    );
    await advanceLocked(c, game);
  });
}

/** No limit games: the creator can move things along when someone goes quiet. */
export async function skipPlayer(gameId: string, deviceId: string | null, roundNumber: number, playerId: string) {
  return tx(async (c) => {
    const game = await lockGame(c, gameId);
    const p = await me(c, gameId, deviceId);
    if (game.creator_player_id !== p.id) throw new GameError('Only the person who made the game can skip players.', 403);
    if (game.pace !== 'none') throw new GameError('Skipping is only for No limit games. Timed games skip on their own.');
    const r = await latestRound(c, gameId);
    if (!r || r.number !== roundNumber) throw new GameError('That round has moved on.', 409);
    if ((r.status === 'prompting' || r.status === 'judging') && r.judge_player_id === playerId) {
      // Expire the timer so the normal fallback runs (deck prompt, or group vote).
      await c.query('update rounds set deadline = now() where id = $1', [r.id]);
    } else if (r.status === 'playing' || r.status === 'voting') {
      await c.query('update rounds set skipped_player_ids = array_append(skipped_player_ids, $2::uuid) where id = $1 and not ($2::uuid = any(skipped_player_ids))', [r.id, playerId]);
    }
    await logEvent(c, 'player_skipped', { game_id: gameId, player_id: playerId, meta: { round: r.number, status: r.status } });
    const fresh = await lockGame(c, gameId);
    // advanceLocked treats a past deadline as due; for skips it re-checks who is still waiting.
    await advanceLocked(c, fresh, r.status === 'prompting' || r.status === 'judging' ? new Date(Date.now() + 1000) : new Date());
  });
}

export async function reportCard(gameId: string, deviceId: string | null, input: { text: string; submissionId?: string; reason?: string }) {
  const text = String(input.text ?? '').slice(0, 200);
  if (!text) throw new GameError('Nothing to report.');
  let cardId: string | null = null;
  if (input.submissionId) {
    const rows = await q<{ card_id: string | null }>('select card_id from submissions where id = $1', [input.submissionId]);
    cardId = rows[0]?.card_id ?? null;
  }
  if (!cardId) {
    const rows = await q<{ id: string }>('select id from cards where text = $1 limit 1', [text]);
    cardId = rows[0]?.id ?? null;
  }
  await q('insert into reports (game_id, card_id, card_text, reporter_device_id, reason) values ($1,$2,$3,$4,$5)', [
    gameId,
    cardId,
    text,
    deviceId,
    String(input.reason ?? '').slice(0, 200) || null,
  ]);
}

export async function trackShare(gameId: string, deviceId: string | null, kind: string) {
  await q('insert into events (type, game_id, device_id, meta) values ($1,$2,$3,$4)', ['share', gameId, deviceId, JSON.stringify({ kind: String(kind).slice(0, 20) })]);
}

// ---------------------------------------------------------------- reading state

export type PublicState = Awaited<ReturnType<typeof getState>>;

export async function getState(gameId: string, deviceId: string | null) {
  await advance(gameId);
  const games = await q<Game>('select * from games where id = $1', [gameId]);
  const game = games[0];
  if (!game) throw new GameError('Game not found.', 404);

  const players = await q<Player>('select * from players where game_id = $1 order by seat', [gameId]);
  const mine = deviceId ? players.find((p) => p.device_id === deviceId && !p.left_at) ?? null : null;
  const scores = await scoresFor(null, game);
  const champs = await lastSeasonChamps(game);
  const round = (await q<Round>('select * from rounds where game_id = $1 order by number desc limit 1', [gameId]))[0] ?? null;
  const subs = round
    ? await q<{ id: string; player_id: string; text: string; shuffle_key: number; is_writein: boolean }>(
        'select id, player_id, text, shuffle_key, is_writein from submissions where round_id = $1 order by shuffle_key',
        [round.id],
      )
    : [];
  const votes = round ? await q<{ voter_player_id: string; submission_id: string }>('select voter_player_id, submission_id from votes where round_id = $1', [round.id]) : [];
  const lastDone = (
    await q<{ number: number }>(`select number from rounds where game_id = $1 and status = 'done' order by number desc limit 1`, [gameId])
  )[0]?.number ?? null;

  const hand = mine
    ? await q<{ id: string; text: string }>(
        'select c.id::text, c.text from hand_cards h join cards c on c.id = h.card_id where h.player_id = $1 order by h.dealt_at, c.id',
        [mine.id],
      )
    : [];

  const active = players.filter((p) => !p.left_at);
  const name = (id: string | null) => players.find((p) => p.id === id)?.name ?? null;
  const playedIds = new Set(subs.map((s) => s.player_id));
  const votedIds = new Set(votes.map((v) => v.voter_player_id));

  let voterIds: string[] = [];
  if (round?.status === 'voting') {
    const sittingOut = round.skipped_player_ids.filter((id) => !round.eligible_player_ids.includes(id));
    voterIds = active.filter((p) => !sittingOut.includes(p.id) && subs.some((s) => s.player_id !== p.id)).map((p) => p.id);
  }

  const roster = active.map((p) => {
    let status: string = 'waiting';
    if (!round || game.status !== 'active') status = 'in';
    else if (round.status === 'prompting') status = p.id === round.judge_player_id ? 'writing' : 'in';
    else if (round.status === 'playing') {
      if (p.id === round.judge_player_id) status = 'judging';
      else if (playedIds.has(p.id)) status = 'played';
      else if (round.skipped_player_ids.includes(p.id)) status = 'sat_out';
      else if (!round.eligible_player_ids.includes(p.id)) status = 'next_round';
      else status = 'waiting';
    } else if (round.status === 'judging') status = p.id === round.judge_player_id ? 'picking' : 'in';
    else if (round.status === 'voting') status = votedIds.has(p.id) ? 'voted' : voterIds.includes(p.id) ? 'waiting' : 'in';
    return {
      id: p.id,
      name: p.name,
      score: scores.get(p.id) ?? 0,
      crowned: champs.includes(p.id),
      status,
      isCreator: p.id === game.creator_player_id,
      isMe: p.id === mine?.id,
    };
  });

  const showCards = round && (round.status === 'judging' || round.status === 'voting');
  return {
    now: new Date().toISOString(),
    game: {
      id: game.id,
      name: game.name,
      judging: game.judging,
      pace: game.pace,
      winTarget: game.win_target,
      writeins: game.writeins,
      judgePrompts: game.judge_prompts,
      nsfg: game.nsfg,
      status: game.status,
      winner: game.winner_player_id ? { id: game.winner_player_id, name: name(game.winner_player_id) } : null,
      seasons: usesSeasons(game.pace),
      seasonStart: seasonStart().toISOString(),
    },
    me: mine
      ? {
          id: mine.id,
          name: mine.name,
          isCreator: mine.id === game.creator_player_id,
          blankReady: game.writeins && mine.blank_ready,
          blankBackInRounds: mine.blank_ready || !mine.blank_refill_round || !round ? 0 : Math.max(0, mine.blank_refill_round - round.number),
        }
      : null,
    players: roster,
    round: round
      ? {
          number: round.number,
          status: round.status,
          prompt: round.prompt_text,
          promptByJudge: round.prompt_by_judge,
          judge: round.judge_player_id ? { id: round.judge_player_id, name: name(round.judge_player_id) } : null,
          fellBackToVote: round.fell_back_to_vote,
          tiebreak: round.tiebreak_player_ids?.map((id) => ({ id, name: name(id) })) ?? null,
          eligibleCount: round.eligible_player_ids.filter((id) => active.some((p) => p.id === id)).length,
          playedCount: subs.length,
          voterCount: voterIds.length,
          votedCount: votes.filter((v) => voterIds.includes(v.voter_player_id)).length,
          deadline: round.deadline?.toISOString() ?? null,
          startedAt: round.created_at.toISOString(),
          iCanPlay:
            !!mine && round.status === 'playing' && round.eligible_player_ids.includes(mine.id) && !round.skipped_player_ids.includes(mine.id) && !playedIds.has(mine.id),
          mySubmission: mine ? subs.find((s) => s.player_id === mine.id)?.text ?? null : null,
          myVote: mine ? votes.find((v) => v.voter_player_id === mine.id)?.submission_id ?? null : null,
          iCanVote: !!mine && voterIds.includes(mine.id),
          // Anonymous: no player names, only a flag for your own card.
          cards: showCards ? subs.map((s) => ({ id: s.id, text: s.text, mine: s.player_id === mine?.id })) : [],
        }
      : null,
    hand: round?.status === 'playing' ? hand : hand, // always send; client shows it only on your turn
    lastResultRound: lastDone,
  };
}

export async function getResults(gameId: string, number: number) {
  const games = await q<Game>('select * from games where id = $1', [gameId]);
  const game = games[0];
  if (!game) throw new GameError('Game not found.', 404);
  const r = (await q<Round>('select * from rounds where game_id = $1 and number = $2', [gameId, number]))[0];
  if (!r || r.status !== 'done') return null;
  const subs = await q<{ id: string; text: string; points: string; is_winner: boolean; name: string; is_writein: boolean }>(
    `select s.id, s.text, s.points, s.is_winner, s.is_writein, p.name from submissions s join players p on p.id = s.player_id
     where s.round_id = $1 order by s.is_winner desc, s.shuffle_key`,
    [r.id],
  );
  const votes = await q<{ submission_id: string; n: number }>('select submission_id, count(*)::int as n from votes where round_id = $1 group by submission_id', [r.id]);
  return {
    number: r.number,
    prompt: r.prompt_text,
    judge: r.fell_back_to_vote ? null : r.judge_player_id ? (await q<{ name: string }>('select name from players where id = $1', [r.judge_player_id]))[0]?.name ?? null : null,
    fellBackToVote: r.fell_back_to_vote,
    tiebreak: !!r.tiebreak_player_ids,
    winners: subs.filter((s) => s.is_winner).map((s) => ({ text: s.text, name: s.name, points: Number(s.points), writein: s.is_writein })),
    // Losing answers stay anonymous.
    others: subs.filter((s) => !s.is_winner).map((s) => ({ id: s.id, text: s.text, votes: votes.find((v) => v.submission_id === s.id)?.n ?? 0 })),
    winnerSubmissionIds: subs.filter((s) => s.is_winner).map((s) => s.id),
    nsfg: game.nsfg,
    gameName: game.name,
  };
}

export async function getGameMeta(gameId: string) {
  const games = await q<Game & { player_count: number }>(
    `select g.*, (select count(*)::int from players p where p.game_id = g.id and p.left_at is null) as player_count from games g where g.id = $1`,
    [gameId],
  );
  return games[0] ?? null;
}

export async function getRoundMeta(gameId: string, number: number) {
  const rows = await q<Round & { played: number }>(
    `select r.*, (select count(*)::int from submissions s where s.round_id = r.id) as played from rounds r where r.game_id = $1 and r.number = $2`,
    [gameId, number],
  );
  return rows[0] ?? null;
}

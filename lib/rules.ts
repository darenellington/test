// Pure game rules. No database access here, so these are easy to unit test.

export type Pace = 'live' | 'casual' | 'daily' | 'none';
export type Judging = 'judge' | 'vote';

export const PACE_SECONDS: Record<Pace, number | null> = {
  live: 60,
  casual: 5 * 60,
  daily: 24 * 60 * 60,
  none: null,
};

export const PACE_LABEL: Record<Pace, string> = {
  live: 'Live · 1 min',
  casual: 'Casual · 5 min',
  daily: 'Daily · 24 hrs',
  none: 'No limit',
};

export const HAND_SIZE = 6;
export const WRITEIN_MAX = 60;
export const PROMPT_MAX = 90;
export const BLANK_REFILL_ROUNDS = 3;
export const JUDGE_PROMPT_EVERY = 4; // every 4th round the judge writes the prompt (when enabled)
export const MIN_PLAYERS = 3;
export const MAX_PLAYERS = 12;
export const SEASON_TZ = 'America/New_York';

/** Target-score games (Live, Casual) end at a score. Daily and No limit run weekly seasons. */
export function usesSeasons(pace: Pace) {
  return pace === 'daily' || pace === 'none';
}

export function deadlineFrom(pace: Pace, from: Date = new Date()): Date | null {
  const s = PACE_SECONDS[pace];
  return s == null ? null : new Date(from.getTime() + s * 1000);
}

/**
 * Group vote tally. Highest vote count wins; a tie splits one point evenly.
 * Returns points per submission id (only winners appear). No votes = no winner.
 */
export function tallyVotes(submissionIds: string[], votes: { submission_id: string }[]): Map<string, number> {
  const counts = new Map<string, number>(submissionIds.map((id) => [id, 0]));
  for (const v of votes) if (counts.has(v.submission_id)) counts.set(v.submission_id, counts.get(v.submission_id)! + 1);
  const max = Math.max(0, ...counts.values());
  const out = new Map<string, number>();
  if (max === 0) return out;
  const winners = [...counts].filter(([, c]) => c === max).map(([id]) => id);
  const share = Math.round((1 / winners.length) * 1000) / 1000;
  for (const id of winners) out.set(id, share);
  return out;
}

export type WinCheck =
  | { kind: 'none' }
  | { kind: 'winner'; playerId: string }
  | { kind: 'tiebreak'; playerIds: string[] };

/**
 * After a round in a target game: nobody at the target = keep going. Otherwise the highest
 * score wins, and an exact tie at the top plays one more round between just those players.
 */
export function checkWin(scores: Map<string, number>, target: number): WinCheck {
  const crossed = [...scores].filter(([, s]) => s >= target - 1e-9);
  if (crossed.length === 0) return { kind: 'none' };
  const top = Math.max(...crossed.map(([, s]) => s));
  const leaders = crossed.filter(([, s]) => Math.abs(s - top) < 1e-9).map(([id]) => id);
  return leaders.length === 1 ? { kind: 'winner', playerId: leaders[0] } : { kind: 'tiebreak', playerIds: leaders.sort() };
}

/** Next judge: the first active player seated after the previous judge, wrapping around. */
export function nextJudge(
  seats: { id: string; seat: number }[],
  prevJudgeSeat: number | null,
  exclude: string[] = [],
): string | null {
  const pool = seats.filter((p) => !exclude.includes(p.id)).sort((a, b) => a.seat - b.seat);
  if (pool.length === 0) return null;
  if (prevJudgeSeat == null) return pool[0].id;
  return (pool.find((p) => p.seat > prevJudgeSeat) ?? pool[0]).id;
}

function tzOffsetMs(at: Date, tz: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: tz,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).formatToParts(at);
  const get = (t: string) => Number(parts.find((p) => p.type === t)!.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return asUtc - Math.floor(at.getTime() / 1000) * 1000;
}

/** Monday 00:00 in the season time zone, for the week containing `at`. Seasons reset here. */
export function seasonStart(at: Date = new Date(), tz: string = SEASON_TZ): Date {
  const local = new Date(at.getTime() + tzOffsetMs(at, tz));
  const dow = (local.getUTCDay() + 6) % 7; // Monday = 0
  const mondayLocal = Date.UTC(local.getUTCFullYear(), local.getUTCMonth(), local.getUTCDate() - dow);
  // Convert local midnight back to an instant. Re-check the offset at that instant for DST edges.
  let guess = mondayLocal - tzOffsetMs(new Date(mondayLocal), tz);
  guess = mondayLocal - tzOffsetMs(new Date(guess), tz);
  return new Date(guess);
}

export function previousSeasonStart(at: Date = new Date(), tz: string = SEASON_TZ): Date {
  const thisWeek = seasonStart(at, tz);
  return seasonStart(new Date(thisWeek.getTime() - 3 * 24 * 3600 * 1000), tz);
}

const ID_ALPHABET = 'abcdefghjkmnpqrstuvwxyz23456789';
export function makeGameId(len = 8, rand: () => number = Math.random) {
  let s = '';
  for (let i = 0; i < len; i++) s += ID_ALPHABET[Math.floor(rand() * ID_ALPHABET.length)];
  return s;
}

export function formatScore(n: number) {
  return Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, '');
}

export function waitingFor(sinceMs: number, nowMs: number = Date.now()) {
  const m = Math.max(0, Math.floor((nowMs - sinceMs) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h`;
  return `${Math.floor(h / 24)}d`;
}

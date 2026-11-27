import { test } from 'node:test';
import assert from 'node:assert/strict';
import { checkWin, nextJudge, seasonStart, tallyVotes, previousSeasonStart } from '../lib/rules.ts';
import { checkWriteIn } from '../lib/moderation.ts';

test('vote tally: majority wins one point', () => {
  const r = tallyVotes(['a', 'b', 'c'], [{ submission_id: 'a' }, { submission_id: 'a' }, { submission_id: 'b' }]);
  assert.deepEqual([...r], [['a', 1]]);
});

test('vote tally: two-way tie splits the point', () => {
  const r = tallyVotes(['a', 'b', 'c'], [{ submission_id: 'a' }, { submission_id: 'b' }]);
  assert.deepEqual([...r].sort(), [['a', 0.5], ['b', 0.5]]);
});

test('vote tally: no votes, no winner', () => {
  assert.equal(tallyVotes(['a', 'b'], []).size, 0);
});

test('win check: nobody at target keeps going', () => {
  assert.deepEqual(checkWin(new Map([['x', 6], ['y', 5]]), 7), { kind: 'none' });
});

test('win check: two cross the target in the same round, higher score wins', () => {
  assert.deepEqual(checkWin(new Map([['x', 7.5], ['y', 7]]), 7), { kind: 'winner', playerId: 'x' });
});

test('win check: exact tie at the top plays a tiebreak', () => {
  assert.deepEqual(checkWin(new Map([['x', 7], ['y', 7], ['z', 3]]), 7), { kind: 'tiebreak', playerIds: ['x', 'y'] });
});

test('judge rotation wraps and skips excluded players', () => {
  const seats = [{ id: 'a', seat: 0 }, { id: 'b', seat: 1 }, { id: 'c', seat: 2 }];
  assert.equal(nextJudge(seats, null), 'a');
  assert.equal(nextJudge(seats, 0), 'b');
  assert.equal(nextJudge(seats, 2), 'a');
  assert.equal(nextJudge(seats, 0, ['b']), 'c');
});

test('season starts Monday 00:00 New York time', () => {
  // Wednesday 2026-11-25 15:00 UTC -> Monday 2026-11-23 05:00 UTC (EST, UTC-5)
  assert.equal(seasonStart(new Date('2026-11-25T15:00:00Z')).toISOString(), '2026-11-23T05:00:00.000Z');
  // Sunday night 23:30 ET is still the old week
  assert.equal(seasonStart(new Date('2026-11-30T04:30:00Z')).toISOString(), '2026-11-23T05:00:00.000Z');
  // Monday 00:30 ET is the new week
  assert.equal(seasonStart(new Date('2026-11-30T05:30:00Z')).toISOString(), '2026-11-30T05:00:00.000Z');
  // Summer (EDT, UTC-4)
  assert.equal(seasonStart(new Date('2026-07-15T12:00:00Z')).toISOString(), '2026-07-13T04:00:00.000Z');
  assert.equal(previousSeasonStart(new Date('2026-11-25T15:00:00Z')).toISOString(), '2026-11-16T05:00:00.000Z');
});

const opts = (nsfg = false) => ({ nsfg, playerNames: ['Daren', 'Ava', 'Sam'], max: 60 });

test('write-ins: clean mode blocks swearing, NSFG allows it', () => {
  assert.equal(checkWriteIn('a shitty voicemail', opts()).ok, false);
  assert.equal(checkWriteIn('a shitty voicemail', opts(true)).ok, true);
});

test('write-ins: phone numbers, links and handles are blocked', () => {
  assert.equal(checkWriteIn('call 407-555-1234', opts()).ok, false);
  assert.equal(checkWriteIn('text (407) 555 1234 now', opts()).ok, false);
  assert.equal(checkWriteIn('go to example.com', opts()).ok, false);
  assert.equal(checkWriteIn('dm @someone', opts()).ok, false);
});

test('write-ins: names outside the game are blocked, players are fine', () => {
  assert.equal(checkWriteIn("Jennifer's new boyfriend", opts()).ok, false);
  assert.equal(checkWriteIn("Ava's new boyfriend", opts()).ok, true);
});

test('write-ins: slurs blocked in every mode, length capped', () => {
  assert.equal(checkWriteIn('you retard', opts(true)).ok, false);
  assert.equal(checkWriteIn('x'.repeat(61), opts()).ok, false);
  assert.equal(checkWriteIn('A normal funny answer.', opts()).ok, true);
});

test('write-ins: NSFG blocks minors', () => {
  assert.equal(checkWriteIn('a teen at the party', opts(true)).ok, false);
});

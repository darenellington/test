# Group Chaos

"Don't hate the group chat." An async fill-in-the-blank party game played through group texts. Every turn is a link with its own preview card; tapping it opens the game in the browser. No app, no account.

Web MVP built from the 2026-11-27 handoff (`for-code/group-chaos-web-mvp-2026-11-27` in the brain). Approved screens: https://claude.ai/artifact/53CJZK9UrHzYaQLHP7w72K

## What's in it

| Area | Where |
| --- | --- |
| Game rules (judging, votes, ties, timers, seasons, tiebreaks) | `lib/rules.ts` (pure), `lib/engine.ts` (database) |
| Write-in / prompt filter (profanity in clean mode, slurs always, phone numbers, links, outside names) | `lib/moderation.ts` |
| Device token (signed cookie + localStorage backup, no Supabase Auth) | `lib/session.ts`, `lib/client.ts` |
| Screens: join, lobby, your turn, hand it back, judge / vote, results, game over, old-tab | `components/GameClient.tsx` |
| Create game / play again | `components/CreateForm.tsx` |
| Link previews (1200x630, NSFG never shows card text) | `app/api/og/...`, `lib/meta.ts` |
| Timer job | `app/api/cron/tick`, `db/cron.sql` |
| Analytics for the two test questions, report queue | `/admin?key=...`, views in `db/schema.sql` |
| Starter decks (80 prompts + 300 answers each, original) | `data/decks/clean.json`, `data/decks/nsfg.json` |

Links are flat and stable so native apps can claim them later: `/g/<id>` (invite), `/g/<id>/r/<n>` (a round), `/g/<id>/r/<n>/results`.

Live mode is in: it polls every 2.5 s instead of using Supabase Realtime, hides the per-turn "Send to group" buttons, and rolls from results to the next round on its own. Swapping polling for Realtime later is a contained change in `GameClient.tsx`.

## Deploy (about 20 minutes)

1. **Supabase**: create a new project named `group-chaos` (us-east-1). Free plan is fine to start; on a paid org, turn the spend cap on. Copy the **Transaction pooler** connection string (port 6543).
2. **Database**:
   ```sh
   npm install
   DATABASE_URL='<pooler string>' npm run db:migrate
   DATABASE_URL='<pooler string>' npm run db:seed
   ```
3. **Vercel**: import this repo. Set env vars (see `.env.example`): `DATABASE_URL`, `SESSION_SECRET` (long random), `CRON_SECRET` (long random), `ADMIN_KEY`, `NEXT_PUBLIC_BASE_URL` (the `*.vercel.app` URL for now). Turn on Spend Management with an alert.
4. **Timers**: in the Supabase SQL editor run `db/cron.sql` with your Vercel URL and `CRON_SECRET` filled in. It calls `/api/cron/tick` every minute. (Vercel Hobby cron only runs daily, so `vercel.json` is just a backstop. Every page load also advances overdue rounds.)
5. **Check**: open `/admin?key=<ADMIN_KEY>`.

## Test

```sh
npm test                      # rules + moderation unit tests
# end to end, against a running server and database:
BASE=http://localhost:3000 DATABASE_URL=... CRON_SECRET=... ADMIN_KEY=... node tests/e2e.mjs
```

The end-to-end run plays full games through the API: rotating judge to the target, group vote (can't vote own card), tie splits, timer sit-outs keeping their hand, judge timeout falling back to a vote, late joiners, write-ins joining the group deck, tiebreak rounds, daily seasons and crowns, No limit skips, judge-written prompts, NSFG previews hiding card text, forged device tokens, reports and the analytics views.

## Rules as built

- **Judging**: rotating judge, or group vote (3+ players). Cards are anonymous while judging. A missed judge timer falls back to a group vote. In a vote, a tie splits the point.
- **Pace**: Live 1 min, Casual 5 min, Daily 24 h, No limit. Rounds end early when everyone has played. A no-show sits out, keeps their hand and stays in. No limit games give the creator a "Skip them" button.
- **Scoring**: Live and Casual play to 5 / 7 / 10 (default 7). Daily and No limit run weekly seasons that reset Monday 00:00 Eastern; last week's leader gets a crown. Two crossing the target in one round: higher score wins; an exact tie plays one more round between just them.
- **Write-ins**: one blank per hand, back 3 rounds after use, 60 characters. Winning write-ins join that group's private deck; "Play again" keeps the group. Optional: the judge writes every 4th prompt. The creator can turn write-ins off.
- **NSFG**: set by the creator, 18+ check before joining, 18+ decks, dark palette. Previews and page titles never include card text.
- **Moderation**: report button on cards, `/admin` queue can hide a card everywhere.

-- Group Chaos schema. Idempotent: safe to run more than once.
-- Run with `npm run db:migrate` (reads DATABASE_URL).

create extension if not exists pgcrypto;

create schema if not exists gc;
set search_path = gc, public;

-- A device is a browser that has been given a signed token. No accounts.
create table if not exists devices (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  last_seen_at timestamptz not null default now()
);

-- A group is the set of people behind a run of games. "Play again" keeps the group,
-- so winning write-ins carry over to later games in the same group.
create table if not exists groups (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now()
);

create table if not exists games (
  id text primary key,                         -- short public slug used in links
  group_id uuid not null references groups(id),
  name text not null,
  judging text not null check (judging in ('judge','vote')),
  pace text not null check (pace in ('live','casual','daily','none')),
  win_target int,                              -- null for daily / no limit (weekly seasons)
  writeins boolean not null default true,
  judge_prompts boolean not null default false,
  nsfg boolean not null default false,
  creator_device_id uuid not null references devices(id),
  creator_player_id uuid,
  status text not null default 'lobby' check (status in ('lobby','active','finished')),
  winner_player_id uuid,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz,
  updated_at timestamptz not null default now()
);

create table if not exists players (
  id uuid primary key default gen_random_uuid(),
  game_id text not null references games(id) on delete cascade,
  device_id uuid not null references devices(id),
  name text not null,
  seat int not null,
  invited_by_player_id uuid references players(id),
  blank_ready boolean not null default true,  -- has an unused blank card in hand
  blank_refill_round int,                     -- round number when the next blank arrives
  left_at timestamptz,
  joined_at timestamptz not null default now(),
  unique (game_id, device_id),
  unique (game_id, seat)
);

-- Deck cards. group_id null = starter deck; set = that group's private deck (winning write-ins).
create table if not exists cards (
  id bigserial primary key,
  deck text not null check (deck in ('clean','nsfg')),
  kind text not null check (kind in ('prompt','answer')),
  text text not null,
  group_id uuid references groups(id),
  source text not null default 'starter' check (source in ('starter','writein','judge')),
  hidden boolean not null default false,       -- pulled after reports
  created_at timestamptz not null default now()
);
create unique index if not exists cards_starter_uniq on cards (deck, kind, text) where group_id is null;
create unique index if not exists cards_group_uniq on cards (group_id, deck, kind, text) where group_id is not null;

create table if not exists hand_cards (
  player_id uuid not null references players(id) on delete cascade,
  card_id bigint not null references cards(id),
  dealt_at timestamptz not null default now(),
  primary key (player_id, card_id)
);

create table if not exists rounds (
  id uuid primary key default gen_random_uuid(),
  game_id text not null references games(id) on delete cascade,
  number int not null,
  status text not null check (status in ('prompting','playing','judging','voting','done')),
  prompt_text text,
  prompt_card_id bigint references cards(id),
  prompt_by_judge boolean not null default false,
  judge_player_id uuid references players(id),
  fell_back_to_vote boolean not null default false,
  tiebreak_player_ids uuid[],                  -- set for a sudden-death round
  eligible_player_ids uuid[] not null default '{}',  -- who may play this round
  skipped_player_ids uuid[] not null default '{}',   -- sat out (timer or creator skip)
  deadline timestamptz,                        -- null = no limit
  created_at timestamptz not null default now(),
  judged_at timestamptz,
  closed_at timestamptz,
  unique (game_id, number)
);

create table if not exists submissions (
  id uuid primary key default gen_random_uuid(),
  round_id uuid not null references rounds(id) on delete cascade,
  player_id uuid not null references players(id),
  card_id bigint references cards(id),
  text text not null,
  is_writein boolean not null default false,
  shuffle_key int not null default (floor(random() * 1000000))::int,
  points numeric(6,3) not null default 0,
  is_winner boolean not null default false,
  created_at timestamptz not null default now(),
  unique (round_id, player_id)
);

create table if not exists votes (
  round_id uuid not null references rounds(id) on delete cascade,
  voter_player_id uuid not null references players(id),
  submission_id uuid not null references submissions(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (round_id, voter_player_id)
);

create table if not exists reports (
  id uuid primary key default gen_random_uuid(),
  game_id text references games(id) on delete set null,
  card_id bigint references cards(id),
  card_text text not null,
  reporter_device_id uuid references devices(id),
  reason text,
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);

-- Product analytics. One row per thing that happened.
create table if not exists events (
  id bigserial primary key,
  type text not null,
  game_id text,
  player_id uuid,
  device_id uuid,
  meta jsonb not null default '{}',
  at timestamptz not null default now()
);

create index if not exists players_game_idx on players (game_id);
create index if not exists players_device_idx on players (device_id);
create index if not exists rounds_game_idx on rounds (game_id, number desc);
create index if not exists rounds_open_deadline_idx on rounds (deadline) where status <> 'done';
create index if not exists submissions_round_idx on submissions (round_id);
create index if not exists events_type_idx on events (type, at);
create index if not exists events_game_idx on events (game_id, at);
create index if not exists cards_deck_idx on cards (deck, kind) where hidden = false;

-- Test question 1: what share of games are still active 7 days after they start?
-- "Active at day 7" = at least one card played on or after started_at + 7 days.
create or replace view stats_day7_retention as
select
  count(*) filter (where g.started_at <= now() - interval '7 days') as games_old_enough,
  count(*) filter (
    where g.started_at <= now() - interval '7 days'
      and exists (
        select 1 from submissions s join rounds r on r.id = s.round_id
        where r.game_id = g.id and s.created_at >= g.started_at + interval '7 days')
  ) as games_active_day7
from games g
where g.started_at is not null;

-- Test question 2: how many invited players go on to create their own game?
-- Invited = joined a game someone else created. Converted = that device later created a game.
create or replace view stats_invite_conversion as
with invited as (
  select p.device_id, min(p.joined_at) as first_joined
  from players p join games g on g.id = p.game_id
  where g.creator_device_id <> p.device_id
  group by p.device_id
)
select
  count(*) as invited_players,
  count(*) filter (where exists (
    select 1 from games g2 where g2.creator_device_id = i.device_id and g2.created_at > i.first_joined
  )) as went_on_to_create
from invited i;

-- The app connects with the service connection string and is the only client.
-- Lock the schema away from Supabase's public API roles.
do $$ begin
  if exists (select 1 from pg_roles where rolname = 'anon') then
    execute 'revoke all on schema gc from anon, authenticated';
  end if;
end $$;

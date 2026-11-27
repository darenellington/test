import { q } from '@/lib/db';
import AdminReports from '@/components/AdminReports';

export const dynamic = 'force-dynamic';
export const metadata = { title: 'Admin · Group Chaos', robots: { index: false } };

export default async function Admin({ searchParams }: { searchParams: Promise<{ key?: string }> }) {
  const { key } = await searchParams;
  const want = process.env.ADMIN_KEY;
  if (!want || want === 'change-me' || key !== want) {
    return <main className="mode-day"><div className="wrap"><h1 className="h1">Nope.</h1></div></main>;
  }
  const [ret] = await q<{ games_old_enough: number; games_active_day7: number }>('select * from stats_day7_retention');
  const [inv] = await q<{ invited_players: number; went_on_to_create: number }>('select * from stats_invite_conversion');
  const [totals] = await q<{ games: number; started: number; players: number; plays: number }>(
    `select (select count(*)::int from games) games, (select count(*)::int from games where started_at is not null) started,
            (select count(*)::int from players) players, (select count(*)::int from submissions) plays`,
  );
  const reports = await q<{ id: string; card_id: string | null; card_text: string; reason: string | null; game_id: string | null; created_at: Date; n: number }>(
    `select r.id, r.card_id, r.card_text, r.reason, r.game_id, r.created_at,
            (select count(*)::int from reports r2 where r2.card_text = r.card_text) n
     from reports r where r.resolved_at is null order by r.created_at desc limit 100`,
  );
  const pct = (a: number, b: number) => (b ? `${Math.round((100 * a) / b)}%` : 'n/a');
  return (
    <main className="mode-day">
      <div className="wrap" style={{ maxWidth: 720 }}>
        <h1 className="h1">Admin</h1>
        <div className="panel">
          <div className="eyebrow">Test question 1 · still active at day 7</div>
          <div className="h2">{pct(Number(ret.games_active_day7), Number(ret.games_old_enough))}</div>
          <span className="small">{ret.games_active_day7} of {ret.games_old_enough} games that started 7+ days ago had a card played on day 7 or later.</span>
        </div>
        <div className="panel">
          <div className="eyebrow">Test question 2 · invited players who made their own game</div>
          <div className="h2">{pct(Number(inv.went_on_to_create), Number(inv.invited_players))}</div>
          <span className="small">{inv.went_on_to_create} of {inv.invited_players} invited players (by device) later created a game.</span>
        </div>
        <div className="panel small">
          {totals.games} games created · {totals.started} started · {totals.players} player seats · {totals.plays} cards played
        </div>
        <div className="eyebrow">Open reports · {reports.length}</div>
        <AdminReports adminKey={key!} reports={reports.map((r) => ({ ...r, created_at: r.created_at.toISOString() }))} />
      </div>
    </main>
  );
}

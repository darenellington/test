'use client';
import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { api } from '@/lib/client';

type Pace = 'live' | 'casual' | 'daily' | 'none';

export default function CreateForm({ from }: { from: string | null }) {
  const router = useRouter();
  const [name, setName] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [judging, setJudging] = useState<'judge' | 'vote'>('judge');
  const [pace, setPace] = useState<Pace>('casual');
  const [winTarget, setWinTarget] = useState(7);
  const [writeins, setWriteins] = useState(true);
  const [judgePrompts, setJudgePrompts] = useState(false);
  const [nsfg, setNsfg] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!from) return;
    api(`/api/games/${from}`)
      .then((s: any) => {
        setName(s.game.name);
        setJudging(s.game.judging);
        setPace(s.game.pace);
        if (s.game.winTarget) setWinTarget(s.game.winTarget);
        setWriteins(s.game.writeins);
        setJudgePrompts(s.game.judgePrompts);
        setNsfg(s.game.nsfg);
        if (s.me) setDisplayName(s.me.name);
      })
      .catch(() => {});
  }, [from]);

  const seasons = pace === 'daily' || pace === 'none';

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ gameId: string }>('/api/games', {
        body: { name, displayName, judging, pace, winTarget, writeins, judgePrompts, nsfg, fromGameId: from },
      });
      router.push(`/g/${r.gameId}`);
    } catch (err: any) {
      setError(err.message);
      setBusy(false);
    }
  }

  return (
    <main className={nsfg ? 'mode-nsfg' : 'mode-day'}>
      <form className="wrap" onSubmit={submit}>
        <div className="topbar">
          <a className="brand" href="/">Group Chaos</a>
          {nsfg && <span className="adult">18+</span>}
        </div>
        <h1 className="h1">{from ? 'Play again' : 'New game'}</h1>

        <label className="field">
          Name the group
          <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={30} placeholder="Dinner Club" required />
        </label>
        <label className="field">
          Your name
          <input className="input" value={displayName} onChange={(e) => setDisplayName(e.target.value)} maxLength={20} placeholder="What should we call you?" autoComplete="nickname" required />
        </label>

        <fieldset className="seg">
          <legend>Who picks the winner</legend>
          <div className="opts">
            <label><input type="radio" name="judging" checked={judging === 'judge'} onChange={() => setJudging('judge')} />Rotating judge<small>One person picks each round</small></label>
            <label><input type="radio" name="judging" checked={judging === 'vote'} onChange={() => setJudging('vote')} />Group vote<small>Can&apos;t vote for your own</small></label>
          </div>
        </fieldset>

        <fieldset className="seg">
          <legend>Pace</legend>
          <div className="opts">
            <label><input type="radio" name="pace" checked={pace === 'live'} onChange={() => setPace('live')} />Live<small>1 min a turn</small></label>
            <label><input type="radio" name="pace" checked={pace === 'casual'} onChange={() => setPace('casual')} />Casual<small>5 min a turn</small></label>
            <label><input type="radio" name="pace" checked={pace === 'daily'} onChange={() => setPace('daily')} />Daily<small>24 hrs a turn</small></label>
            <label><input type="radio" name="pace" checked={pace === 'none'} onChange={() => setPace('none')} />No limit<small>You can skip slowpokes</small></label>
          </div>
          <span className="small muted">Every round ends early once everyone has played.</span>
        </fieldset>

        {seasons ? (
          <div className="panel small">Weekly seasons: the scoreboard resets every Monday, and last week&apos;s winner gets a crown.</div>
        ) : (
          <fieldset className="seg">
            <legend>First to</legend>
            <div className="opts three">
              {[5, 7, 10].map((n) => (
                <label key={n}><input type="radio" name="target" checked={winTarget === n} onChange={() => setWinTarget(n)} />{n} points</label>
              ))}
            </div>
          </fieldset>
        )}

        <label className="switch">
          <span>Write-ins<small>One blank card per hand, 60 characters</small></span>
          <input type="checkbox" checked={writeins} onChange={(e) => setWriteins(e.target.checked)} />
        </label>
        {judging === 'judge' && (
          <label className="switch">
            <span>Judge writes a prompt<small>Every 4th round the judge makes one up</small></span>
            <input type="checkbox" checked={judgePrompts} onChange={(e) => setJudgePrompts(e.target.checked)} />
          </label>
        )}
        <label className="switch">
          <span>NSFG mode <span className="adult">18+</span><small>Not Safe For Group: adult decks, dark look. Previews never show card text.</small></span>
          <input type="checkbox" checked={nsfg} onChange={(e) => setNsfg(e.target.checked)} />
        </label>

        {error && <div className="error" role="alert">{error}</div>}
        <button className="btn" type="submit" disabled={busy}>{busy ? 'Making it…' : 'Create game'}</button>
        <p className="small muted center">{judging === 'vote' ? 'Group vote needs at least 3 players.' : 'You need at least 3 players to start.'}</p>
      </form>
    </main>
  );
}

'use client';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, shareToGroup } from '@/lib/client';
import type { PublicState } from '@/lib/engine';

type Results = {
  number: number;
  prompt: string | null;
  judge: string | null;
  fellBackToVote: boolean;
  tiebreak: boolean;
  winners: { text: string; name: string; points: number; writein: boolean }[];
  others: { id: string; text: string; votes: number }[];
  winnerSubmissionIds: string[];
  nsfg: boolean;
  gameName: string;
};

const fmt = (n: number) => (Number.isInteger(n) ? String(n) : n.toFixed(1).replace(/\.0$/, ''));
const origin = () => window.location.origin;

function since(iso: string, now: number) {
  const m = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60000));
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

function left(iso: string | null, now: number) {
  if (!iso) return null;
  const s = Math.max(0, Math.round((new Date(iso).getTime() - now) / 1000));
  if (s >= 3600) return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m left`;
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')} left`;
}

function Crown() {
  return (
    <svg className="crown" width="16" height="14" viewBox="0 0 16 14" role="img" aria-label="Last week's winner">
      <path d="M1 12h14L13.5 3.5 10.5 7 8 1.5 5.5 7 2.5 3.5z" fill="currentColor" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round" />
    </svg>
  );
}

function ShareIcon() {
  return (
    <svg width="20" height="22" viewBox="0 0 20 22" aria-hidden="true">
      <path d="M10 14V2M5 6l5-5 5 5M3 11v9h14v-9" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

const STATUS_LABEL: Record<string, string> = {
  played: 'Played',
  judging: 'Judging',
  picking: 'Picking',
  writing: 'Writing the prompt',
  sat_out: 'Sat out',
  next_round: 'In next round',
  voted: 'Voted',
  in: '',
};

export default function GameClient({ gameId, resultsRound }: { gameId: string; resultsRound?: number }) {
  const [state, setState] = useState<PublicState | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [moved, setMoved] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [showResults, setShowResults] = useState<number | null>(resultsRound ?? null);
  const tabId = useMemo(() => Math.random().toString(36).slice(2), []);
  const seenKey = `gc_seen_${gameId}`;

  const say = useCallback((msg: string) => {
    setToast(msg);
    setTimeout(() => setToast(null), 2600);
  }, []);

  const load = useCallback(async () => {
    try {
      const s = await api<PublicState>(`/api/games/${gameId}`);
      setState(s);
      setLoadError(null);
    } catch (e: any) {
      setLoadError(e.status === 404 ? "This game doesn't exist. Check the link." : e.message);
    }
  }, [gameId]);

  // iPhone opens a new tab for every tapped link. The newest tab wins; older ones step aside.
  const claim = useCallback(() => {
    setMoved(false);
    try {
      new BroadcastChannel(`gc:${gameId}`).postMessage({ type: 'claim', tabId });
    } catch {}
    try {
      localStorage.setItem(`gc_tab_${gameId}`, `${tabId}:${Date.now()}`);
    } catch {}
  }, [gameId, tabId]);

  useEffect(() => {
    let bc: BroadcastChannel | null = null;
    try {
      bc = new BroadcastChannel(`gc:${gameId}`);
      bc.onmessage = (e) => {
        if (e.data?.type === 'claim' && e.data.tabId !== tabId) setMoved(true);
      };
    } catch {}
    const onStorage = (e: StorageEvent) => {
      if (e.key === `gc_tab_${gameId}` && e.newValue && !e.newValue.startsWith(`${tabId}:`)) setMoved(true);
    };
    window.addEventListener('storage', onStorage);
    claim();
    return () => {
      bc?.close();
      window.removeEventListener('storage', onStorage);
    };
  }, [gameId, tabId, claim]);

  // Polling: fast for Live games, slow otherwise, paused while the tab is hidden or retired.
  const live = state?.game.pace === 'live';
  useEffect(() => {
    if (moved) return;
    load();
    const every = live ? 2500 : 8000;
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') load();
    }, every);
    const onVis = () => document.visibilityState === 'visible' && load();
    document.addEventListener('visibilitychange', onVis);
    return () => {
      clearInterval(t);
      document.removeEventListener('visibilitychange', onVis);
    };
  }, [load, live, moved]);

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  // After a round closes, show its result once before moving on.
  useEffect(() => {
    if (!state?.me || state.lastResultRound == null || showResults != null) return;
    let seen: number | null = null;
    try {
      const v = localStorage.getItem(seenKey);
      seen = v == null ? null : Number(v);
    } catch {}
    if (seen == null) {
      // First visit: don't replay rounds from before you got here.
      try {
        localStorage.setItem(seenKey, String(state.lastResultRound));
      } catch {}
      return;
    }
    if (state.lastResultRound > seen) setShowResults(state.lastResultRound);
  }, [state, seenKey, showResults]);

  const markSeen = (n: number) => {
    try {
      const v = Number(localStorage.getItem(seenKey) ?? -1);
      localStorage.setItem(seenKey, String(Math.max(v, n)));
    } catch {}
    setShowResults(null);
    if (resultsRound != null) window.history.replaceState(null, '', `/g/${gameId}`);
  };

  async function act(action: string, body: Record<string, unknown>, success?: string) {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ state: PublicState }>(`/api/games/${gameId}/${action}`, { body });
      if (r.state) setState(r.state);
      if (success) say(success);
      return true;
    } catch (e: any) {
      setError(e.message);
      if (e.status === 409) load();
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function share(kind: string, text: string, path: string) {
    const res = await shareToGroup(text, `${origin()}${path}`);
    if (res === 'copied') say('Link copied. Paste it in the group chat.');
    if (res !== 'cancelled') api(`/api/games/${gameId}/share`, { body: { kind } }).catch(() => {});
  }

  async function report(text: string, submissionId?: string) {
    if (!window.confirm(`Report this card?\n\n"${text}"`)) return;
    try {
      await api(`/api/games/${gameId}/report`, { body: { text, submissionId } });
      say('Reported. Thanks for flagging it.');
    } catch (e: any) {
      say(e.message);
    }
  }

  const mode = state?.game.nsfg ? 'mode-nsfg' : 'mode-day';

  if (moved) {
    return (
      <main className={mode}>
        <div className="wrap">
          <Top state={state} />
          <h1 className="h1">This game moved to your newest tab.</h1>
          <p style={{ fontSize: 17, fontWeight: 700 }}>You opened a newer link for this game, so we paused this one. You can close this tab.</p>
          <div className="spacer" />
          <button className="btn ghost" type="button" onClick={() => { claim(); load(); }}>Use this tab instead</button>
        </div>
      </main>
    );
  }

  if (loadError && !state) {
    return (
      <main className="mode-day">
        <div className="wrap">
          <a className="brand" href="/">Group Chaos</a>
          <h1 className="h1">Hmm.</h1>
          <p style={{ fontWeight: 700 }}>{loadError}</p>
          <a className="btn" href="/new">Start a new game</a>
        </div>
      </main>
    );
  }

  if (!state) {
    return (
      <main className="mode-day">
        <div className="wrap">
          <a className="brand" href="/">Group Chaos</a>
          <p className="eyebrow">Loading…</p>
        </div>
      </main>
    );
  }

  const g = state.game;
  const r = state.round;
  const me = state.me;
  const roundPath = r ? `/g/${gameId}/r/${r.number}` : `/g/${gameId}`;
  const shareRound = () =>
    share('round', g.nsfg ? `${g.name}: NSFG round ${r?.number} is waiting.` : `${g.name}: round ${r?.number} of Group Chaos. You're up.`, roundPath);
  const nudge = (name: string) => share('nudge', `${name}, ${g.name} is waiting on you.`, roundPath);

  let body: React.ReactNode;
  if (!me) {
    body = <Join state={state} onJoin={(displayName, invitedBy) => act('join', { displayName, invitedBy }, "You're in.")} busy={busy} />;
  } else if (showResults != null) {
    body = (
      <ResultsView
        gameId={gameId}
        number={showResults}
        state={state}
        onNext={() => markSeen(showResults)}
        onShare={(res) => share('results', g.nsfg ? `${g.name}: NSFG round ${res.number} results are in.` : `${res.winners.map((w) => w.name).join(' and ') || 'Nobody'} won round ${res.number} in ${g.name}.`, `/g/${gameId}/r/${res.number}/results`)}
        onReport={report}
        live={!!live}
      />
    );
  } else if (g.status === 'lobby') {
    body = (
      <Lobby
        state={state}
        busy={busy}
        onStart={() => act('start', {}, "Game's on.")}
        onInvite={() => share('invite', g.nsfg ? `Join ${g.name} on Group Chaos. NSFG game, 18+.` : `Join ${g.name} on Group Chaos.`, `/g/${gameId}?i=${me.id}`)}
      />
    );
  } else if (g.status === 'finished') {
    body = <Finished state={state} gameId={gameId} onShowLast={() => state.lastResultRound != null && setShowResults(state.lastResultRound)} />;
  } else if (!r) {
    body = <p className="eyebrow">Dealing…</p>;
  } else if (r.status === 'prompting') {
    body = r.judge?.id === me.id ? (
      <WritePrompt state={state} busy={busy} now={now} onSubmit={(text) => act('prompt', { round: r.number, text }, 'Prompt sent.')} />
    ) : (
      <Waiting state={state} now={now} title={`${r.judge?.name} is writing the prompt.`} onShare={live ? undefined : shareRound} onNudge={nudge} onSkip={(pid) => act('skip', { round: r.number, playerId: pid })} />
    );
  } else if (r.status === 'playing' && r.iCanPlay) {
    body = <YourTurn state={state} busy={busy} now={now} onPlay={(p) => act('play', { round: r.number, ...p })} onReport={report} />;
  } else if (r.status === 'playing') {
    body = (
      <HandBack
        state={state}
        now={now}
        onShare={live ? undefined : shareRound}
        onNudge={live ? undefined : nudge}
        onSkip={(pid) => act('skip', { round: r.number, playerId: pid }, 'Skipped.')}
      />
    );
  } else if (r.status === 'judging' || r.status === 'voting') {
    body = (
      <Judge
        state={state}
        busy={busy}
        now={now}
        onPick={(id) => act(r.status === 'judging' ? 'judge' : 'vote', { round: r.number, submissionId: id }, r.status === 'judging' ? undefined : 'Vote in.')}
        onReport={report}
        onShare={live ? undefined : shareRound}
        onNudge={live ? undefined : nudge}
        onSkip={(pid) => act('skip', { round: r.number, playerId: pid }, 'Skipped.')}
      />
    );
  }

  return (
    <main className={mode}>
      <div className="wrap">
        <Top state={state} counter={!!me && showResults == null} />
        {error && <div className="error" role="alert">{error}</div>}
        {body}
      </div>
      {toast && <div className="toast" role="status">{toast}</div>}
    </main>
  );
}

function Top({ state, counter = false }: { state: PublicState | null; counter?: boolean }) {
  const r = state?.round;
  const active = counter && state?.game.status === 'active' && r;
  return (
    <div className="topbar">
      <a className="brand" href="/">Group Chaos</a>
      <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
        {state?.game.nsfg && <span className="adult">18+</span>}
        {active && r.status === 'playing' && <span className="pill">{r.playedCount} of {r.eligibleCount} played</span>}
        {active && r.status === 'voting' && <span className="pill">{r.votedCount} of {r.voterCount} voted</span>}
      </div>
    </div>
  );
}

function RoundLine({ state, now }: { state: PublicState; now: number }) {
  const r = state.round!;
  const who = r.status === 'voting' ? (r.fellBackToVote ? 'Judge timed out · group vote' : 'Group vote') : r.judge ? `${r.judge.name} is judging` : 'Group vote';
  const t = left(r.deadline, now);
  return (
    <div className="eyebrow" style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
      <span>Round {r.number} · {r.tiebreak ? 'Tiebreak · ' : ''}{who}</span>
      {t && <span>{t}</span>}
    </div>
  );
}

function Join({ state, onJoin, busy }: { state: PublicState; onJoin: (name: string, invitedBy: string | null) => void; busy: boolean }) {
  const [name, setName] = useState('');
  const [adult, setAdult] = useState(false);
  const g = state.game;
  const invitedBy = typeof window !== 'undefined' ? new URLSearchParams(window.location.search).get('i') : null;
  return (
    <form className="stack" style={{ flex: 1 }} onSubmit={(e) => { e.preventDefault(); onJoin(name, invitedBy); }}>
      <h1 className="hero">Group<br />Chaos</h1>
      <div className="tag">Don&apos;t hate the group chat.</div>
      <p style={{ fontSize: 20, fontWeight: 700, lineHeight: 1.3, marginTop: 18 }}>
        {g.name} {g.status === 'lobby' ? 'is starting a game' : 'started a game'} and you&apos;re in it.
      </p>
      {g.nsfg && (
        <div className="panel">
          <div className="row"><strong>This is an NSFG game</strong><span className="adult">18+</span></div>
          <span className="small">Not Safe For Group: adult cards and crude humor.</span>
          <label className="switch" style={{ padding: 8, border: 'none' }}>
            <span>I&apos;m 18 or older</span>
            <input type="checkbox" checked={adult} onChange={(e) => setAdult(e.target.checked)} required />
          </label>
        </div>
      )}
      <label className="field">
        What should we call you?
        <input className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={20} autoComplete="nickname" required />
      </label>
      <span className="small">No account, no password. This phone remembers you.</span>
      <div className="spacer" />
      <button className="btn" type="submit" disabled={busy || (g.nsfg && !adult) || g.status === 'finished'}>{g.status === 'finished' ? 'This game is over' : 'Join the game'}</button>
    </form>
  );
}

function Lobby({ state, busy, onStart, onInvite }: { state: PublicState; busy: boolean; onStart: () => void; onInvite: () => void }) {
  const g = state.game;
  const need = Math.max(0, 3 - state.players.length);
  return (
    <>
      <h1 className="h1">{g.name}</h1>
      <div className="eyebrow">
        {g.judging === 'judge' ? 'Rotating judge' : 'Group vote'} · {({ live: 'Live', casual: 'Casual', daily: 'Daily', none: 'No limit' } as const)[g.pace]} · {g.seasons ? 'Weekly seasons' : `First to ${g.winTarget}`}
      </div>
      <div className="panel">
        <div className="eyebrow">Who&apos;s in · {state.players.length}</div>
        {state.players.map((p) => (
          <div className="row" key={p.id}><span className="who">{p.name}{p.isMe ? ' (you)' : ''}</span><span>{p.isCreator ? 'Started it' : 'In'}</span></div>
        ))}
      </div>
      <p style={{ fontWeight: 700 }}>{need > 0 ? `Invite at least ${need} more ${need === 1 ? 'person' : 'people'} to start.` : 'Ready when you are. People can still join after it starts.'}</p>
      <div className="spacer" />
      <button className="btn hot" type="button" onClick={onInvite}><ShareIcon /> Invite the group</button>
      {state.me?.isCreator ? (
        <button className="btn" type="button" onClick={onStart} disabled={busy || need > 0}>Start the game</button>
      ) : (
        <p className="center small" style={{ fontWeight: 700 }}>Waiting for {state.players.find((p) => p.isCreator)?.name} to start.</p>
      )}
    </>
  );
}

function YourTurn({ state, busy, now, onPlay, onReport }: { state: PublicState; busy: boolean; now: number; onPlay: (p: { cardId?: string; writeIn?: string }) => void; onReport: (t: string) => void }) {
  const r = state.round!;
  const [sel, setSel] = useState<string | null>(null);
  const [writing, setWriting] = useState(false);
  const [text, setText] = useState('');
  const me = state.me!;
  const canWrite = state.game.writeins && me.blankReady;
  return (
    <>
      <RoundLine state={state} now={now} />
      <div className="prompt">{r.prompt}</div>
      {r.promptByJudge && <div className="small" style={{ fontWeight: 700 }}>Written by {r.judge?.name}</div>}
      <div className="eyebrow" style={{ marginTop: 6 }}>Your hand · tap one</div>
      <div className="hand">
        {state.hand.map((c) => (
          <button key={c.id} type="button" className="handcard" aria-pressed={sel === c.id && !writing} onClick={() => { setSel(c.id); setWriting(false); }}>
            {c.text}
          </button>
        ))}
        {state.game.writeins && (
          <button type="button" className="handcard blank" aria-pressed={writing} disabled={!canWrite} onClick={() => { setWriting(true); setSel(null); }}>
            {canWrite ? 'Blank card: write your own' : `Blank card back in ${me.blankBackInRounds || 1} round${me.blankBackInRounds === 1 ? '' : 's'}`}
          </button>
        )}
      </div>
      {writing && (
        <label className="field">
          Write your answer
          <textarea className="input" value={text} onChange={(e) => setText(e.target.value.slice(0, 60))} maxLength={60} autoFocus />
          <span className="small muted">{60 - text.length} characters left. Names of people outside this game, phone numbers and links are blocked.</span>
        </label>
      )}
      <div className="spacer" />
      <button
        className="btn"
        type="button"
        disabled={busy || (writing ? !text.trim() : !sel)}
        onClick={() => (writing ? onPlay({ writeIn: text }) : sel && onPlay({ cardId: sel }))}
      >
        Play this card
      </button>
      {sel && !writing && (
        <button type="button" className="linkbtn" onClick={() => onReport(state.hand.find((c) => c.id === sel)?.text ?? '')}>Report this card</button>
      )}
    </>
  );
}

function Roster({ state, now, onNudge, onSkip }: { state: PublicState; now: number; onNudge?: (name: string) => void; onSkip?: (id: string) => void }) {
  const r = state.round!;
  const canSkip = state.me?.isCreator && state.game.pace === 'none';
  const header = r.status === 'voting' ? `Round ${r.number} · ${r.votedCount} of ${r.voterCount} voted` : `Round ${r.number} · ${r.playedCount} of ${r.eligibleCount} played`;
  return (
    <div className="panel">
      <div className="eyebrow">{header}</div>
      {state.players.map((p) => {
        const waiting = p.status === 'waiting' || p.status === 'picking' || p.status === 'writing';
        return (
          <div className={`row${waiting ? ' waiting' : ''}`} key={p.id}>
            <span className="who">{p.crowned && <Crown />}{p.isMe ? 'You' : p.name}</span>
            <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
              <span className="state">{waiting ? `${p.status === 'waiting' ? 'Waiting' : STATUS_LABEL[p.status]} · ${since(r.startedAt, now)}` : STATUS_LABEL[p.status]}</span>
              {waiting && !p.isMe && canSkip && onSkip && (
                <button type="button" className="rowbtn" onClick={() => window.confirm(`Skip ${p.name} this round?`) && onSkip(p.id)}>Skip them</button>
              )}
            </span>
          </div>
        );
      })}
      {onNudge && <NudgeLinks state={state} onNudge={onNudge} />}
    </div>
  );
}

function NudgeLinks({ state, onNudge }: { state: PublicState; onNudge: (name: string) => void }) {
  const waiting = state.players.filter((p) => !p.isMe && (p.status === 'waiting' || p.status === 'picking' || p.status === 'writing'));
  if (!waiting.length) return null;
  return (
    <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'center', gap: 4 }}>
      {waiting.map((p) => (
        <button key={p.id} type="button" className="linkbtn" onClick={() => onNudge(p.name)}>Nudge {p.name}</button>
      ))}
    </div>
  );
}

function HandBack({ state, now, onShare, onNudge, onSkip }: { state: PublicState; now: number; onShare?: () => void; onNudge?: (n: string) => void; onSkip: (id: string) => void }) {
  const r = state.round!;
  const me = state.me!;
  const status = state.players.find((p) => p.isMe)?.status;
  let title: React.ReactNode = <>Card<br />played.</>;
  if (r.judge?.id === me.id) title = <>You&apos;re<br />judging.</>;
  else if (status === 'sat_out') title = <>You sat<br />this one out.</>;
  else if (status === 'next_round') title = <>You&apos;re in<br />next round.</>;
  return (
    <>
      <h1 className="h1">{title}</h1>
      {r.mySubmission && <div className="answer played">{r.mySubmission}</div>}
      {r.judge?.id === me.id && <div className="prompt">{r.prompt}</div>}
      {status === 'sat_out' && <p className="small" style={{ fontWeight: 700 }}>The timer ran out. You kept your hand and you&apos;re back in next round.</p>}
      <RoundLine state={state} now={now} />
      <Roster state={state} now={now} onSkip={onSkip} />
      <div className="spacer" />
      {onShare && (
        <>
          <button className="btn hot" type="button" onClick={onShare}><ShareIcon /> Send to group</button>
          <div className="small center">Opens your texts with the link filled in.</div>
        </>
      )}
      {onNudge && <NudgeLinks state={state} onNudge={onNudge} />}
    </>
  );
}

function Waiting({ state, now, title, onShare, onNudge, onSkip }: { state: PublicState; now: number; title: string; onShare?: () => void; onNudge: (n: string) => void; onSkip: (id: string) => void }) {
  return (
    <>
      <h1 className="h1" style={{ fontSize: 40 }}>{title}</h1>
      <RoundLine state={state} now={now} />
      <Roster state={state} now={now} onSkip={onSkip} />
      <div className="spacer" />
      {onShare && <button className="btn hot" type="button" onClick={onShare}><ShareIcon /> Send to group</button>}
      <NudgeLinks state={state} onNudge={onNudge} />
    </>
  );
}

function WritePrompt({ state, busy, now, onSubmit }: { state: PublicState; busy: boolean; now: number; onSubmit: (t: string) => void }) {
  const [text, setText] = useState('');
  return (
    <>
      <RoundLine state={state} now={now} />
      <h1 className="h1" style={{ fontSize: 40 }}>You write<br />the prompt.</h1>
      <p style={{ fontWeight: 700 }}>Use ________ for the blank, or ask a question. If the timer runs out we&apos;ll draw one from the deck.</p>
      <label className="field">
        Your prompt
        <textarea className="input" value={text} onChange={(e) => setText(e.target.value.slice(0, 90))} placeholder="The real reason I left the group chat: ________" maxLength={90} autoFocus />
        <span className="small muted">{90 - text.length} characters left</span>
      </label>
      <div className="spacer" />
      <button className="btn" type="button" disabled={busy || !text.trim()} onClick={() => onSubmit(text)}>Send it</button>
    </>
  );
}

function Judge({
  state, busy, now, onPick, onReport, onShare, onNudge, onSkip,
}: {
  state: PublicState; busy: boolean; now: number; onPick: (id: string) => void; onReport: (t: string, id?: string) => void;
  onShare?: () => void; onNudge?: (n: string) => void; onSkip: (id: string) => void;
}) {
  const r = state.round!;
  const me = state.me!;
  const isJudge = r.status === 'judging' && r.judge?.id === me.id;
  const voting = r.status === 'voting';
  const [sel, setSel] = useState<string | null>(r.myVote);
  useEffect(() => setSel(r.myVote), [r.myVote]);
  const canPick = isJudge || (voting && r.iCanVote);

  let title: string;
  if (isJudge) title = 'Pick the winner.';
  else if (voting && r.iCanVote) title = r.myVote ? 'Vote in.' : 'Vote for the best.';
  else if (voting) title = 'The group is voting.';
  else title = `${r.judge?.name} is picking.`;

  return (
    <>
      <RoundLine state={state} now={now} />
      <h1 className="h1" style={{ fontSize: 40 }}>{title}</h1>
      <div className="prompt">{r.prompt}</div>
      <div className="eyebrow">{voting ? "Names are hidden. You can't vote for your own." : 'Names are hidden until the winner is picked.'}</div>
      <div className="pick">
        {r.cards.map((c) => (
          <div key={c.id} style={{ position: 'relative' }}>
            <button
              type="button"
              className="pickcard"
              aria-pressed={sel === c.id}
              disabled={!canPick || c.mine || busy}
              onClick={() => (isJudge ? setSel(c.id) : (setSel(c.id), onPick(c.id)))}
            >
              {c.text}
              {c.mine && <span className="note">Your card</span>}
            </button>
            <button type="button" className="report" onClick={() => onReport(c.text, c.id)} aria-label={`Report card: ${c.text}`}>Report</button>
          </div>
        ))}
      </div>
      {isJudge && (
        <button className="btn" type="button" disabled={!sel || busy} onClick={() => sel && onPick(sel)}>This one wins</button>
      )}
      {!isJudge && <Roster state={state} now={now} onSkip={onSkip} />}
      <div className="spacer" />
      {!isJudge && onShare && <button className="btn hot" type="button" onClick={onShare}><ShareIcon /> Send to group</button>}
      {!isJudge && onNudge && <NudgeLinks state={state} onNudge={onNudge} />}
    </>
  );
}

function Scoreboard({ state }: { state: PublicState }) {
  const g = state.game;
  const sorted = [...state.players].sort((a, b) => b.score - a.score);
  return (
    <div className="panel">
      <div className="eyebrow">{g.seasons ? 'This week · resets Monday' : `Scoreboard · first to ${g.winTarget}`}</div>
      {sorted.map((p) => (
        <div className="row" key={p.id}>
          <span className="who">{p.crowned && <Crown />}{p.isMe ? `${p.name} (you)` : p.name}</span>
          <span style={{ fontFamily: 'Anton, Impact, sans-serif', fontSize: 20 }}>{fmt(p.score)}</span>
        </div>
      ))}
    </div>
  );
}

function ResultsView({
  gameId, number, state, onNext, onShare, onReport, live,
}: {
  gameId: string; number: number; state: PublicState; onNext: () => void; onShare: (r: Results) => void; onReport: (t: string, id?: string) => void; live: boolean;
}) {
  const [res, setRes] = useState<Results | null | undefined>(undefined);
  useEffect(() => {
    api<{ results: Results | null }>(`/api/games/${gameId}/results?round=${number}`).then((x) => setRes(x.results)).catch(() => setRes(null));
  }, [gameId, number]);
  // Live games roll on by themselves after a short look at the result.
  const nextRef = useRef(onNext);
  nextRef.current = onNext;
  useEffect(() => {
    if (!live || !res || state.game.status !== 'active') return;
    const t = setTimeout(() => nextRef.current(), 8000);
    return () => clearTimeout(t);
  }, [live, res, state.game.status]);

  if (res === undefined) return <p className="eyebrow">Loading the result…</p>;
  if (res === null) {
    return (
      <>
        <h1 className="h1">Round {number} isn&apos;t done yet.</h1>
        <div className="spacer" />
        <button className="btn" type="button" onClick={onNext}>Go to the game</button>
      </>
    );
  }
  const names = res.winners.map((w) => w.name);
  const headline =
    names.length === 0 ? 'No winner this round.' : names.length === 1 ? `${names[0]} wins.` : `${names.join(' and ')} split it.`;
  const how = res.fellBackToVote ? 'The judge timed out, so the group voted.' : res.judge ? `Picked by ${res.judge}.` : 'Picked by group vote.';
  return (
    <>
      <div className="eyebrow">Round {res.number} {res.tiebreak ? '· Tiebreak ' : ''}winner</div>
      <div className="prompt">{res.prompt}</div>
      {res.winners.map((w, i) => (
        <div key={i} className="stack">
          <div className="winner-badge">Winner</div>
          <div className="answer played" style={{ fontSize: 22 }}>{w.text}</div>
        </div>
      ))}
      <h1 className="h1" style={{ fontSize: 40 }}>{headline}</h1>
      <p className="small" style={{ fontWeight: 700, margin: 0 }}>{how}{res.winners.some((w) => w.writein) ? ' A write-in won, so it joins your group’s deck.' : ''}</p>
      {res.others.length > 0 && (
        <div className="stack">
          <div className="eyebrow">The other answers</div>
          {res.others.map((o, i) => (
            <div key={o.id} className={`answer ${['tilt-a', 'tilt-b', 'tilt-c'][i % 3]}`} style={{ fontSize: 16 }}>
              {o.text}
              <button type="button" className="report" onClick={() => onReport(o.text, o.id)} aria-label={`Report card: ${o.text}`}>Report</button>
            </div>
          ))}
        </div>
      )}
      <Scoreboard state={state} />
      <div className="spacer" />
      {state.game.status === 'active' && <button className="btn" type="button" onClick={onNext}>{live ? 'Next round (starting…)' : 'Next round'}</button>}
      {state.game.status === 'finished' && <button className="btn" type="button" onClick={onNext}>Final scores</button>}
      {!live && <button className="btn hot" type="button" onClick={() => onShare(res)}><ShareIcon /> Send results to group</button>}
    </>
  );
}

function Finished({ state, gameId, onShowLast }: { state: PublicState; gameId: string; onShowLast: () => void }) {
  const w = state.game.winner;
  return (
    <>
      <div className="eyebrow">Game over</div>
      <h1 className="hero">{w ? `${w.name}` : 'Nobody'}<br />wins.</h1>
      <div className="tag">Don&apos;t hate the group chat.</div>
      <Scoreboard state={state} />
      <button type="button" className="linkbtn" onClick={onShowLast}>See the last round</button>
      <div className="spacer" />
      <a className="btn" href={`/new?from=${gameId}`}>Play again</a>
    </>
  );
}

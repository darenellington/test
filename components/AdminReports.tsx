'use client';
import { useState } from 'react';

type R = { id: string; card_id: string | null; card_text: string; reason: string | null; game_id: string | null; created_at: string; n: number };

export default function AdminReports({ adminKey, reports }: { adminKey: string; reports: R[] }) {
  const [done, setDone] = useState<string[]>([]);
  async function resolve(r: R, hide: boolean) {
    await fetch('/api/admin', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key: adminKey, reportId: r.id, cardId: hide ? r.card_id : null }) });
    setDone((d) => [...d, r.id]);
  }
  const open = reports.filter((r) => !done.includes(r.id));
  if (!open.length) return <p className="small">Nothing to review.</p>;
  return (
    <div className="stack">
      {open.map((r) => (
        <div className="panel" key={r.id}>
          <strong>{r.card_text}</strong>
          <span className="small">Reported {r.n}× · game {r.game_id ?? 'n/a'} · {new Date(r.created_at).toLocaleString()}{r.reason ? ` · ${r.reason}` : ''}</span>
          <div style={{ display: 'flex', gap: 8 }}>
            {r.card_id && <button className="rowbtn" type="button" onClick={() => resolve(r, true)}>Hide card everywhere</button>}
            <button className="rowbtn" type="button" onClick={() => resolve(r, false)}>Dismiss</button>
          </div>
        </div>
      ))}
    </div>
  );
}

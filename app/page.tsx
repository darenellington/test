import Link from 'next/link';

export default function Home() {
  return (
    <main className="mode-day">
      <div className="wrap">
        <h1 className="hero" style={{ fontSize: 96, marginTop: 32 }}>Group<br />Chaos</h1>
        <div className="tag" style={{ fontSize: 20 }}>Don&apos;t hate the group chat.</div>
        <div className="prompt" style={{ marginTop: 24 }}>Worst thing to reply-all with: ________</div>
        <div className="answer tilt-a" style={{ marginLeft: 24 }}>A voice memo of me chewing.</div>
        <p style={{ fontSize: 18, fontWeight: 700, lineHeight: 1.35, marginTop: 16 }}>
          A fill-in-the-blank party game you play right in your group texts. Every turn is a link. No app, no account.
        </p>
        <div className="spacer" />
        <Link className="btn" href="/new">Start a game</Link>
        <p className="small muted center">Already invited? Tap the link your group sent.</p>
      </div>
    </main>
  );
}

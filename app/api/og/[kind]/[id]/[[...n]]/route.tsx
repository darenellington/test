import { ImageResponse } from 'next/og';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { getGameMeta, getResults, getRoundMeta } from '@/lib/engine';

export const runtime = 'nodejs';

// 1200x630 preview cards. iMessage and Google Messages crop to a wide rectangle, so the
// important text stays centered with generous margins. NSFG images never show card text.

let fonts: Promise<{ name: string; data: Buffer; weight: 400 | 500 | 700; style: 'normal' }[]> | null = null;
function loadFonts() {
  if (!fonts) {
    const dir = path.join(process.cwd(), 'assets', 'fonts');
    fonts = Promise.all([
      readFile(path.join(dir, 'anton-latin-400-normal.woff')).then((data) => ({ name: 'Anton', data, weight: 400 as const, style: 'normal' as const })),
      readFile(path.join(dir, 'space-grotesk-latin-700-normal.woff')).then((data) => ({ name: 'Space Grotesk', data, weight: 700 as const, style: 'normal' as const })),
    ]);
  }
  return fonts;
}

const DAY = { bg: '#FFE14D', pink: '#FF2E7E', ink: '#141414', white: '#FFFFFF' };
const NIGHT = { bg: '#0F0E17', magenta: '#FF3DA5', violet: '#8B7CFF', text: '#F2EEFF', sub: '#B3ACCB' };

function sizeFor(text: string, big: number) {
  const n = text.length;
  if (n <= 30) return big;
  if (n <= 50) return Math.round(big * 0.82);
  if (n <= 70) return Math.round(big * 0.7);
  return Math.round(big * 0.6);
}

const IMMUTABLE = 'public, max-age=31536000, s-maxage=31536000, immutable';
const SHORT = 'public, max-age=60, s-maxage=60';

function Frame({ children, bg }: { children: React.ReactNode; bg: string }) {
  return (
    <div style={{ width: 1200, height: 630, background: bg, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', padding: '64px 110px' }}>
      {children}
    </div>
  );
}

function Header({ right, color }: { right: React.ReactNode; color: string }) {
  return (
    <div style={{ display: 'flex', width: '100%', justifyContent: 'space-between', alignItems: 'center', marginBottom: 34 }}>
      <div style={{ fontFamily: 'Anton', fontSize: 40, color, textTransform: 'uppercase', letterSpacing: 1 }}>Group Chaos</div>
      {right}
    </div>
  );
}

function Badge({ text }: { text: string }) {
  return (
    <div style={{ display: 'flex', fontFamily: 'Anton', fontSize: 30, textTransform: 'uppercase', background: DAY.pink, color: DAY.ink, border: `4px solid ${DAY.ink}`, borderRadius: 10, padding: '4px 18px' }}>
      {text}
    </div>
  );
}

function Adult() {
  return <div style={{ display: 'flex', fontFamily: 'Space Grotesk', fontSize: 28, color: NIGHT.magenta, border: `3px solid ${NIGHT.magenta}`, borderRadius: 999, padding: '4px 18px' }}>18+</div>;
}

function NsfgCard({ line }: { line: string }) {
  return (
    <Frame bg={NIGHT.bg}>
      <Header color={NIGHT.text} right={<Adult />} />
      <div style={{ display: 'flex', fontFamily: 'Anton', fontSize: 104, lineHeight: 1, textTransform: 'uppercase', color: NIGHT.magenta, textAlign: 'center' }}>{line}</div>
      <div style={{ display: 'flex', fontFamily: 'Space Grotesk', fontSize: 34, color: NIGHT.sub, marginTop: 28 }}>Cards hidden until you tap</div>
    </Frame>
  );
}

function image(el: React.ReactElement, cache: string) {
  return loadFonts().then(
    (f) =>
      new ImageResponse(el, {
        width: 1200,
        height: 630,
        fonts: f,
        headers: { 'Cache-Control': cache, 'CDN-Cache-Control': cache },
      }),
  );
}

export async function GET(_req: Request, ctx: { params: Promise<{ kind: string; id: string; n?: string[] }> }) {
  const { kind, id, n } = await ctx.params;
  const g = await getGameMeta(id).catch(() => null);
  const num = Number(n?.[0] ?? 0);

  if (!g) {
    return image(
      <Frame bg={DAY.bg}>
        <div style={{ display: 'flex', fontFamily: 'Anton', fontSize: 150, color: DAY.ink, textTransform: 'uppercase' }}>Group Chaos</div>
      </Frame>,
      SHORT,
    );
  }

  if (kind === 'invite') {
    if (g.nsfg) return image(<NsfgCard line="NSFG game waiting" />, 'public, max-age=3600, s-maxage=3600');
    return image(
      <Frame bg={DAY.bg}>
        <div style={{ display: 'flex', fontFamily: 'Anton', fontSize: 170, lineHeight: 0.9, color: DAY.ink, textTransform: 'uppercase' }}>Group Chaos</div>
        <div style={{ display: 'flex', transform: 'rotate(-3deg)', marginTop: 30, background: DAY.pink, border: `5px solid ${DAY.ink}`, borderRadius: 12, padding: '10px 26px', fontFamily: 'Space Grotesk', fontSize: 40, color: DAY.ink, boxShadow: `8px 8px 0 ${DAY.ink}` }}>
          Don&apos;t hate the group chat.
        </div>
        <div style={{ display: 'flex', fontFamily: 'Space Grotesk', fontSize: 38, color: DAY.ink, marginTop: 40 }}>Join {g.name}</div>
      </Frame>,
      'public, max-age=3600, s-maxage=3600',
    );
  }

  if (kind === 'round') {
    if (g.nsfg) return image(<NsfgCard line="NSFG round waiting" />, IMMUTABLE);
    const r = await getRoundMeta(id, num).catch(() => null);
    const prompt = r?.prompt_text;
    return image(
      <Frame bg={DAY.bg}>
        <Header color={DAY.ink} right={<Badge text={`Round ${num}`} />} />
        <div style={{ display: 'flex', width: '100%', transform: 'rotate(-1.5deg)', background: DAY.pink, border: `6px solid ${DAY.ink}`, borderRadius: 22, padding: '34px 40px', boxShadow: `12px 12px 0 ${DAY.ink}`, minHeight: 300, alignItems: 'center' }}>
          <div style={{ display: 'flex', fontFamily: 'Anton', fontSize: prompt ? sizeFor(prompt, 74) : 74, lineHeight: 1.05, textTransform: 'uppercase', color: DAY.ink }}>
            {prompt ?? 'The judge is writing this one.'}
          </div>
        </div>
      </Frame>,
      prompt ? IMMUTABLE : SHORT,
    );
  }

  if (kind === 'result') {
    if (g.nsfg) return image(<NsfgCard line={`Round ${num} results`} />, IMMUTABLE);
    const res = await getResults(id, num).catch(() => null);
    if (!res) return image(<Frame bg={DAY.pink}><div style={{ display: 'flex', fontFamily: 'Anton', fontSize: 110, color: DAY.ink, textTransform: 'uppercase' }}>Results soon</div></Frame>, SHORT);
    const win = res.winners[0];
    const names = res.winners.map((w) => w.name).join(' and ');
    return image(
      <Frame bg={DAY.pink}>
        <Header color={DAY.ink} right={<div style={{ display: 'flex', fontFamily: 'Anton', fontSize: 32, color: DAY.ink, textTransform: 'uppercase' }}>{`Round ${num} winner`}</div>} />
        <div style={{ display: 'flex', width: '100%', transform: 'rotate(-1.5deg)', background: DAY.white, border: `6px solid ${DAY.ink}`, borderRadius: 22, padding: '34px 40px', boxShadow: `12px 12px 0 ${DAY.ink}`, minHeight: 250, alignItems: 'center' }}>
          <div style={{ display: 'flex', fontFamily: 'Anton', fontSize: win ? sizeFor(win.text, 80) : 80, lineHeight: 1.05, textTransform: 'uppercase', color: DAY.ink }}>{win ? win.text : 'No winner this round'}</div>
        </div>
        <div style={{ display: 'flex', fontFamily: 'Anton', fontSize: 40, color: DAY.ink, textTransform: 'uppercase', marginTop: 40 }}>{names ? `${names} ${res.winners.length > 1 ? 'split it' : 'wins'}` : ' '}</div>
      </Frame>,
      IMMUTABLE,
    );
  }

  return new Response('not found', { status: 404 });
}

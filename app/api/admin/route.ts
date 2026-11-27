import { q } from '@/lib/db';
import { body, fail, ok } from '@/lib/api';

function authed(req: Request, b?: Record<string, any>) {
  const key = process.env.ADMIN_KEY;
  const given = new URL(req.url).searchParams.get('key') ?? b?.key;
  return !!key && key !== 'change-me' && given === key;
}

/** Hide a reported card from every deck, and mark its reports resolved. */
export async function POST(req: Request) {
  try {
    const b = await body(req);
    if (!authed(req, b)) return new Response('unauthorized', { status: 401 });
    if (b.cardId) await q('update cards set hidden = true where id = $1', [b.cardId]);
    await q('update reports set resolved_at = now() where id = $1', [b.reportId]);
    return ok();
  } catch (e) {
    return fail(e);
  }
}

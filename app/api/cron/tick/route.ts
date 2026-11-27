import { tickAll } from '@/lib/engine';
import { fail, ok } from '@/lib/api';

// Closes rounds whose timers ran out, even if nobody opens the game.
// Called every minute by Supabase pg_cron (see db/cron.sql) and daily by Vercel cron as a backstop.
async function run(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) return new Response('unauthorized', { status: 401 });
  try {
    return ok({ advanced: await tickAll() });
  } catch (e) {
    return fail(e);
  }
}
export const GET = run;
export const POST = run;

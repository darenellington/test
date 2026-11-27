import { castVote, getResults, getState, joinGame, judgePick, playCard, reportCard, skipPlayer, startGame, trackShare, writePrompt, GameError } from '@/lib/engine';
import { body, fail, ok, withToken } from '@/lib/api';
import { currentDeviceId, setDeviceCookie } from '@/lib/session';

type Ctx = { params: Promise<{ id: string; action: string }> };

export async function GET(req: Request, ctx: Ctx) {
  try {
    const { id, action } = await ctx.params;
    if (action !== 'results') throw new GameError('Not found.', 404);
    const n = Number(new URL(req.url).searchParams.get('round'));
    return ok({ results: await getResults(id, n) });
  } catch (e) {
    return fail(e);
  }
}

export async function POST(req: Request, ctx: Ctx) {
  try {
    const { id, action } = await ctx.params;
    const b = await body(req);
    const dev = await currentDeviceId();
    const round = Number(b.round);
    switch (action) {
      case 'join': {
        const { deviceId } = await joinGame(id, dev, String(b.displayName ?? ''), b.invitedBy ? String(b.invitedBy) : null);
        await setDeviceCookie(deviceId);
        return ok(withToken({ state: await getState(id, deviceId) }, deviceId));
      }
      case 'start':
        await startGame(id, dev);
        break;
      case 'play':
        await playCard(id, dev, { roundNumber: round, cardId: b.cardId ? String(b.cardId) : undefined, writeIn: b.writeIn != null ? String(b.writeIn) : undefined });
        break;
      case 'prompt':
        await writePrompt(id, dev, round, String(b.text ?? ''));
        break;
      case 'judge':
        await judgePick(id, dev, round, String(b.submissionId));
        break;
      case 'vote':
        await castVote(id, dev, round, String(b.submissionId));
        break;
      case 'skip':
        await skipPlayer(id, dev, round, String(b.playerId));
        break;
      case 'report':
        await reportCard(id, dev, { text: String(b.text ?? ''), submissionId: b.submissionId ? String(b.submissionId) : undefined, reason: b.reason });
        return ok();
      case 'share':
        await trackShare(id, dev, String(b.kind ?? 'link'));
        return ok();
      default:
        throw new GameError('Not found.', 404);
    }
    return ok({ state: await getState(id, dev) });
  } catch (e) {
    return fail(e);
  }
}

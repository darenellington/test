import { createGame } from '@/lib/engine';
import { body, fail, ok, withToken } from '@/lib/api';
import { currentDeviceId, setDeviceCookie } from '@/lib/session';

export async function POST(req: Request) {
  try {
    const b = await body(req);
    const { gameId, deviceId } = await createGame(await currentDeviceId(), {
      name: String(b.name ?? ''),
      displayName: String(b.displayName ?? ''),
      judging: b.judging,
      pace: b.pace,
      winTarget: b.winTarget,
      writeins: b.writeins !== false,
      judgePrompts: !!b.judgePrompts,
      nsfg: !!b.nsfg,
      fromGameId: b.fromGameId ? String(b.fromGameId) : undefined,
    });
    await setDeviceCookie(deviceId);
    return ok(withToken({ gameId }, deviceId));
  } catch (e) {
    return fail(e);
  }
}

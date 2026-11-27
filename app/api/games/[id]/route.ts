import { getState } from '@/lib/engine';
import { fail, ok } from '@/lib/api';
import { currentDeviceId } from '@/lib/session';

export async function GET(_req: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const { id } = await ctx.params;
    return ok(await getState(id, await currentDeviceId()));
  } catch (e) {
    return fail(e);
  }
}

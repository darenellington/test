import { NextResponse } from 'next/server';
import { GameError } from './engine';
import { signDevice } from './session';

export function ok(data: unknown = { ok: true }) {
  return NextResponse.json(data, { headers: { 'Cache-Control': 'no-store' } });
}

export function fail(e: unknown) {
  if (e instanceof GameError) return NextResponse.json({ error: e.message }, { status: e.status, headers: { 'Cache-Control': 'no-store' } });
  console.error(e);
  return NextResponse.json({ error: 'Something broke. Try again in a second.' }, { status: 500 });
}

export function withToken(data: Record<string, unknown>, deviceId: string) {
  return { ...data, deviceToken: signDevice(deviceId) };
}

export async function body(req: Request): Promise<Record<string, any>> {
  try {
    return (await req.json()) ?? {};
  } catch {
    return {};
  }
}

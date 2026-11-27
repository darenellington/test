import { createHmac, timingSafeEqual } from 'node:crypto';
import { cookies, headers } from 'next/headers';

export const DEVICE_COOKIE = 'gc_dev';
export const DEVICE_HEADER = 'x-gc-device';
const TWO_YEARS = 60 * 60 * 24 * 730;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function secret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s === 'change-me') {
    if (process.env.NODE_ENV === 'production') throw new Error('SESSION_SECRET must be set');
    return 'dev-only-secret';
  }
  return s;
}

function sig(id: string) {
  return createHmac('sha256', secret()).update(id).digest('base64url').slice(0, 32);
}

export function signDevice(id: string) {
  return `${id}.${sig(id)}`;
}

export function verifyDevice(token: string | undefined | null): string | null {
  if (!token) return null;
  const [id, s] = token.split('.');
  if (!id || !s || !UUID.test(id)) return null;
  const want = Buffer.from(sig(id));
  const got = Buffer.from(s);
  if (want.length !== got.length || !timingSafeEqual(want, got)) return null;
  return id;
}

/** Device id from the cookie, falling back to the localStorage copy the client sends as a header. */
export async function currentDeviceId(): Promise<string | null> {
  const c = await cookies();
  const fromCookie = verifyDevice(c.get(DEVICE_COOKIE)?.value);
  if (fromCookie) return fromCookie;
  const h = await headers();
  return verifyDevice(h.get(DEVICE_HEADER));
}

export async function setDeviceCookie(id: string) {
  const c = await cookies();
  c.set(DEVICE_COOKIE, signDevice(id), {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: TWO_YEARS,
  });
}

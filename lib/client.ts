'use client';
// Browser-side helpers: the device token backup, API calls and sharing.

const TOKEN_KEY = 'gc_device';

export function getToken(): string | null {
  try {
    return localStorage.getItem(TOKEN_KEY);
  } catch {
    return null;
  }
}

export function saveToken(t: string | undefined) {
  if (!t) return;
  try {
    localStorage.setItem(TOKEN_KEY, t);
  } catch {}
}

export async function api<T = any>(path: string, init?: { method?: string; body?: unknown }): Promise<T> {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  const t = getToken();
  if (t) headers['x-gc-device'] = t;
  const res = await fetch(path, {
    method: init?.method ?? (init?.body ? 'POST' : 'GET'),
    headers,
    body: init?.body ? JSON.stringify(init.body) : undefined,
    credentials: 'same-origin',
    cache: 'no-store',
  });
  const data = await res.json().catch(() => ({}));
  if (data?.deviceToken) saveToken(data.deviceToken);
  if (!res.ok) {
    const err = new Error(data?.error ?? 'Something broke. Try again.') as Error & { status: number };
    err.status = res.status;
    throw err;
  }
  return data as T;
}

export type ShareResult = 'shared' | 'sms' | 'copied' | 'cancelled';

/** Web Share sheet first, then the SMS app with the message filled in, then the clipboard. */
export async function shareToGroup(text: string, url: string, opts: { preferSms?: boolean } = {}): Promise<ShareResult> {
  const nav = navigator as Navigator & { share?: (d: ShareData) => Promise<void>; canShare?: (d: ShareData) => boolean };
  const data = { text, url };
  if (nav.share && !opts.preferSms) {
    try {
      await nav.share(data);
      return 'shared';
    } catch (e: any) {
      if (e?.name === 'AbortError') return 'cancelled';
    }
  }
  const body = encodeURIComponent(`${text} ${url}`);
  if (/iphone|ipad|android/i.test(navigator.userAgent)) {
    // "sms:&body=" works on iOS, "sms:?body=" on Android. "?&" satisfies both.
    window.location.href = `sms:?&body=${body}`;
    return 'sms';
  }
  try {
    await navigator.clipboard.writeText(`${text} ${url}`);
    return 'copied';
  } catch {
    window.prompt('Copy this and paste it in your group chat:', `${text} ${url}`);
    return 'copied';
  }
}

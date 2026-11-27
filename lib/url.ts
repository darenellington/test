export function baseUrl() {
  const b = process.env.NEXT_PUBLIC_BASE_URL || (process.env.VERCEL_PROJECT_PRODUCTION_URL ? `https://${process.env.VERCEL_PROJECT_PRODUCTION_URL}` : 'http://localhost:3000');
  return b.replace(/\/$/, '');
}
// Link shapes. Kept flat and stable so native apps can claim them later (universal links / app links).
export const gameUrl = (id: string) => `/g/${id}`;
export const roundUrl = (id: string, n: number) => `/g/${id}/r/${n}`;
export const resultsUrl = (id: string, n: number) => `/g/${id}/r/${n}/results`;

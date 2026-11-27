import type { Metadata, Viewport } from 'next';
import './globals.css';
import { baseUrl } from '@/lib/url';

export const metadata: Metadata = {
  metadataBase: new URL(baseUrl()),
  title: 'Group Chaos',
  description: "Don't hate the group chat. A fill-in-the-blank party game you play through your group texts.",
  openGraph: { siteName: 'Group Chaos', type: 'website' },
  appleWebApp: { title: 'Group Chaos' },
};

export const viewport: Viewport = { width: 'device-width', initialScale: 1, themeColor: '#FFE14D' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}

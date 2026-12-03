import type { ReactNode } from 'react';

export const metadata = {
  title: 'Jesus on the Rooftop',
};

// Placeholder shell: the public share page and admin screens come after the backend modules.
export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}

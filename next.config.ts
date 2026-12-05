import type { NextConfig } from 'next';

/**
 * Security headers (Module 12, docs/security.md).
 * - Everywhere: HSTS (2 years, subdomains; no preload until the domain is final), no MIME
 *   sniffing, a strict referrer policy, no browser features.
 * - Admin API: may never be framed (frame-ancestors 'none' + X-Frame-Options), no referrer.
 * - API JSON: a CSP that blocks everything, so a response opened directly in a browser can
 *   never run anything. The admin docs page sets its own, slightly looser CSP.
 */
const everywhere = [
  { key: 'Strict-Transport-Security', value: 'max-age=63072000; includeSubDomains' },
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  { key: 'Permissions-Policy', value: 'camera=(), microphone=(), geolocation=(), payment=()' },
];

const apiOnly = [
  { key: 'Content-Security-Policy', value: "default-src 'none'; frame-ancestors 'none'" },
];

const adminOnly = [
  { key: 'X-Frame-Options', value: 'DENY' },
  { key: 'Referrer-Policy', value: 'no-referrer' },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  async headers() {
    return [
      { source: '/:path*', headers: everywhere },
      { source: '/api/v1/:path((?!admin/docs$).*)', headers: apiOnly },
      { source: '/api/v1/admin/:path*', headers: adminOnly },
    ];
  },
};

export default nextConfig;

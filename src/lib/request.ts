/**
 * Client IP for ADMIN audit entries and rate limits. Vercel sets x-forwarded-for (client
 * first) and x-real-ip. Never store disciples' IPs (privacy rule 6).
 */
export function clientIp(headers: Headers): string | null {
  const forwarded = headers.get('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  return headers.get('x-real-ip')?.trim() || null;
}

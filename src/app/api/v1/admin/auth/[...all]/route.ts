import { getAuth } from '@/lib/auth/auth';

/**
 * Better Auth endpoints under /api/v1/admin/auth/* (sign-in, two-factor, sign-out...).
 * See src/lib/auth/auth.ts for the list and the security policy.
 * Better Auth returns its own error shape here ({ code, message }); every other admin
 * endpoint uses the standard { error: { code, message } } shape.
 */
export const dynamic = 'force-dynamic';

export function GET(req: Request) {
  return getAuth().handler(req);
}

export function POST(req: Request) {
  return getAuth().handler(req);
}

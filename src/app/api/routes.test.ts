import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * Walks every route file under src/app/api and checks the security rules that are easy to
 * forget when a new endpoint is added:
 * - every handler of every admin route calls requireAdmin (or requireUserManager, which wraps
 *   it), except the few that are public on purpose (listed below with the reason);
 * - QStash job routes verify the signature;
 * - every route is wrapped in withErrorHandling (standard errors, request id, Sentry) and is
 *   force-dynamic (never cached as a static file by accident).
 */
const API = join(process.cwd(), 'src', 'app', 'api');

/** Admin routes that are public by design. Adding one here needs a reason. */
const PUBLIC_ADMIN_ROUTES: Record<string, string> = {
  'v1/admin/auth/[...all]': 'Better Auth: sign-in, 2FA, sign-out (its own session checks)',
  'v1/admin/auth/accept-invite': 'single-use invitation token, rate-limited',
  'v1/admin/auth/request-password-reset': 'always 200, rate-limited',
  'v1/admin/auth/reset-password': 'single-use reset token, rate-limited',
};

/** Routes that don't use withErrorHandling, with the reason. */
const UNWRAPPED: Record<string, string> = {
  'v1/admin/auth/[...all]': 'Better Auth answers with its own error shape',
};

const METHODS = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const;

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = join(dir, e.name);
    if (e.isDirectory()) return routeFiles(full);
    return e.name === 'route.ts' ? [full] : [];
  });
}

const routes = routeFiles(API).map((file) => ({
  file,
  id: relative(API, file).split(sep).slice(0, -1).join('/'),
  source: readFileSync(file, 'utf8'),
}));

/** Each exported handler's source: from `export const GET =` to the next export. */
function handlers(source: string) {
  const out: { method: string; body: string }[] = [];
  const re = /export\s+(?:const\s+(\w+)\s*=|(?:async\s+)?function\s+(\w+)\s*\()/g;
  const marks = [...source.matchAll(re)].map((m) => ({ name: m[1] ?? m[2]!, index: m.index! }));
  marks.forEach((m, i) => {
    if ((METHODS as readonly string[]).includes(m.name)) {
      out.push({
        method: m.name,
        body: source.slice(m.index, marks[i + 1]?.index ?? source.length),
      });
    }
  });
  // `export { handler as GET, … }`
  for (const m of source.matchAll(/export\s*\{([^}]*)\}/g)) {
    for (const part of m[1]!.split(',')) {
      const name = part.split(/\s+as\s+/)[1]?.trim();
      if (name && (METHODS as readonly string[]).includes(name))
        out.push({ method: name, body: source });
    }
  }
  return out;
}

describe('route files', () => {
  it('found the API routes', () => {
    expect(routes.length).toBeGreaterThan(50);
  });

  const admin = routes.filter((r) => r.id.startsWith('v1/admin/'));

  it.each(admin.map((r) => [r.id, r] as const))('%s: every handler requires an admin', (id, r) => {
    if (PUBLIC_ADMIN_ROUTES[id]) return;
    const hs = handlers(r.source);
    expect(hs.length, `${id} exports no handlers`).toBeGreaterThan(0);
    for (const h of hs) {
      expect(h.body, `${id} ${h.method} does not call requireAdmin`).toMatch(
        /\brequire(Admin|UserManager)\(/,
      );
    }
  });

  it('the public admin routes still exist (keep the list honest)', () => {
    for (const id of Object.keys(PUBLIC_ADMIN_ROUTES)) {
      expect(
        routes.some((r) => r.id === id),
        id,
      ).toBe(true);
    }
  });

  it('requireUserManager really checks the super-admin permission', () => {
    const actor = readFileSync(join(process.cwd(), 'src/server/users/actor.ts'), 'utf8');
    expect(actor).toMatch(/requireAdmin\(req,\s*\{\s*permission:\s*'users\.manage'\s*\}\)/);
  });

  it.each(routes.filter((r) => r.id.startsWith('v1/internal/')).map((r) => [r.id, r] as const))(
    '%s: verifies the QStash signature',
    (_id, r) => {
      expect(r.source).toMatch(/readSignedJson\(/);
    },
  );

  it.each(routes.map((r) => [r.id, r] as const))('%s: wrapped and force-dynamic', (id, r) => {
    if (!UNWRAPPED[id]) {
      for (const h of handlers(r.source)) {
        expect(h.body, `${id} ${h.method} is not wrapped in withErrorHandling`).toMatch(
          /withErrorHandling\(|eventsHandler\(/,
        );
      }
    }
    expect(r.source, `${id} is not force-dynamic`).toMatch(
      /export const dynamic = 'force-dynamic'/,
    );
  });
});

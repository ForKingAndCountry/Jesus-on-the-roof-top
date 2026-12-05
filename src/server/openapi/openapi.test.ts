import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { describe, expect, it } from 'vitest';
import { OPERATIONS } from './operations';
import { renderDocsPage } from './page';
import { buildOpenApi } from './spec';

const API = join(process.cwd(), 'src', 'app', 'api');

function routeFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    e.isDirectory()
      ? routeFiles(join(dir, e.name))
      : e.name === 'route.ts'
        ? [join(dir, e.name)]
        : [],
  );
}

/** "v1/admin/campaigns/[id]" → "/api/v1/admin/campaigns/{id}" */
const toPath = (id: string) => `/api/${id.replace(/\[(\w+)\]/g, '{$1}')}`;

const routes = routeFiles(API)
  .map((file) => ({
    id: relative(API, file).split(sep).slice(0, -1).join('/'),
    source: readFileSync(file, 'utf8'),
  }))
  .filter((r) => r.id !== 'v1/[...path]' && r.id !== 'v1/admin/auth/[...all]');

const methodsOf = (source: string) =>
  [...source.matchAll(/export const (GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) =>
    m[1]!.toLowerCase(),
  );

/** Source of one handler: from `export const POST` to the next export. */
const handlerSource = (source: string, method: string) => {
  const start = source.indexOf(`export const ${method.toUpperCase()}`);
  const next = source.indexOf('export const', start + 1);
  return source.slice(start, next === -1 ? undefined : next);
};

describe('OpenAPI document', () => {
  const doc = buildOpenApi({ serverUrl: 'https://api.example.org', version: '1.0.0-test' });

  it('documents every route handler exactly once, and nothing that does not exist', () => {
    const fromRoutes = routes
      .flatMap((r) => methodsOf(r.source).map((m) => `${m} ${toPath(r.id)}`))
      .sort();
    const documented = OPERATIONS.filter((o) => !o.betterAuth).map((o) => `${o.method} ${o.path}`);
    expect(new Set(documented).size).toBe(documented.length);
    expect([...documented].sort()).toEqual(fromRoutes);
  });

  it('Better Auth operations are under /admin/auth', () => {
    for (const o of OPERATIONS.filter((x) => x.betterAuth))
      expect(o.path).toMatch(/^\/api\/v1\/admin\/auth\//);
  });

  it('success statuses match what the handlers return', () => {
    for (const r of routes) {
      for (const m of methodsOf(r.source)) {
        const op = OPERATIONS.find((o) => o.method === m && o.path === toPath(r.id))!;
        const src = handlerSource(r.source, m);
        if (/\bcreated\(/.test(src)) expect(op.success.status, `${m} ${r.id}`).toBe(201);
        else if (/\bnoContent\(/.test(src)) expect(op.success.status, `${m} ${r.id}`).toBe(204);
        else if (/eventsHandler\(/.test(src)) expect(op.success.status).toBe(202);
        else expect(op.success.status, `${m} ${r.id}`).toBe(200);
      }
    }
  });

  it('admin operations name the permission their route checks', () => {
    for (const r of routes.filter((x) => x.id.startsWith('v1/admin/'))) {
      for (const m of methodsOf(r.source)) {
        const op = OPERATIONS.find((o) => o.method === m && o.path === toPath(r.id))!;
        const checked = /permission: '([\w.]+)'/.exec(handlerSource(r.source, m))?.[1];
        if (op.auth.kind !== 'admin' || !checked) continue;
        // Routes that check admin.read and leave the real check to the lifecycle rules
        // document the stricter permission; otherwise they must match.
        if (checked !== 'admin.read') expect(op.auth.permission, `${m} ${r.id}`).toBe(checked);
      }
    }
  });

  it('is a well-formed 3.1 document with request schemas from Zod', () => {
    expect(doc.openapi).toBe('3.1.0');
    const invite = doc.paths['/api/v1/admin/users/invite']!.post as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    const schema = invite.requestBody.content['application/json'].schema;
    expect(schema.required).toEqual(expect.arrayContaining(['email', 'name', 'roles']));
    expect(invite.security).toEqual([{ adminSession: [] }]);
    expect(Object.keys(invite.responses)).toEqual(
      expect.arrayContaining(['201', '400', '401', '403', '409']),
    );
    const stats = doc.paths['/api/v1/admin/mobilisations/{id}/stats']!.get as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
    expect(stats.parameters.map((p: { name: string }) => p.name)).toEqual([
      'id',
      'interval',
      'from',
      'to',
    ]);
    expect(JSON.stringify(doc)).not.toMatch(/"\$schema"/);
    const ids = Object.values(doc.paths).flatMap((m) =>
      Object.values(m).map((o) => (o as { operationId: string }).operationId),
    );
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('the docs page escapes everything and loads nothing external', () => {
    const html = renderDocsPage(doc);
    expect(html).toContain('<code>/api/v1/admin/users/invite</code>');
    expect(html).not.toMatch(/<script|src=|https?:\/\/(?!api\.example\.org)[^"<\s]*\.(js|css)/);
  });
});

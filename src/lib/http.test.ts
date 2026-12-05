import { afterEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { businessRule, conflict, forbidden, notFound, unauthorized } from './errors';
import { accepted, created, ok, readJson, readQuery, withErrorHandling } from './http';

const ISO_UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe('response helpers', () => {
  it('ok / created / accepted set status and JSON content type', async () => {
    expect(ok({ a: 1 }).status).toBe(200);
    expect(created({ a: 1 }).status).toBe(201);
    const res = accepted();
    expect(res.status).toBe(202);
    expect(res.headers.get('Content-Type')).toContain('application/json');
    expect(await res.json()).toEqual({ accepted: true });
  });
});

describe('withErrorHandling', () => {
  it('passes successful responses through and adds X-Server-Time', async () => {
    const handler = withErrorHandling(() => ok({ hello: 'world' }));
    const res = await handler();
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ hello: 'world' });
    expect(res.headers.get('X-Server-Time')).toMatch(ISO_UTC);
  });

  it('adds X-Server-Time even when the response headers are immutable', async () => {
    const handler = withErrorHandling(() => Response.redirect('https://example.org/', 301));
    const res = await handler();
    expect(res.status).toBe(301);
    expect(res.headers.get('X-Server-Time')).toMatch(ISO_UTC);
  });

  it.each([
    [unauthorized(), 401, 'UNAUTHORIZED'],
    [forbidden(), 403, 'FORBIDDEN'],
    [notFound('Mobilisation'), 404, 'NOT_FOUND'],
    [conflict('SLUG_TAKEN', 'Slug taken'), 409, 'SLUG_TAKEN'],
    [businessRule('OVERLAP', 'Overlaps'), 422, 'OVERLAP'],
  ])('maps AppError %# to status %i and code %s', async (error, status, code) => {
    const res = await withErrorHandling(() => {
      throw error;
    })();
    expect(res.status).toBe(status);
    const body = await res.json();
    expect(body.error.code).toBe(code);
    expect(typeof body.error.message).toBe('string');
    expect(res.headers.get('X-Server-Time')).toMatch(ISO_UTC);
  });

  it('includes details when the AppError has them', async () => {
    const res = await withErrorHandling(() => {
      throw conflict('OVERLAP', 'Overlaps another mobilisation', { conflictingId: 'm_1' });
    })();
    expect(await res.json()).toEqual({
      error: {
        code: 'OVERLAP',
        message: 'Overlaps another mobilisation',
        details: { conflictingId: 'm_1' },
      },
    });
  });

  it('maps a ZodError to 400 VALIDATION_ERROR with field paths', async () => {
    const schema = z.object({ title: z.string().min(3), slug: z.string() });
    const res = await withErrorHandling(() => {
      schema.parse({ title: 'x' });
      return ok({});
    })();
    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error.code).toBe('VALIDATION_ERROR');
    const paths = body.error.details.map((d: { path: string }) => d.path).sort();
    expect(paths).toEqual(['slug', 'title']);
  });

  it('maps unknown errors to 500 and hides internals in production', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('NODE_ENV', 'production');
    const res = await withErrorHandling(() => {
      throw new Error('database password is hunter2');
    })();
    expect(res.status).toBe(500);
    const body = await res.json();
    expect(body).toEqual({
      error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on our side.' },
    });
    expect(JSON.stringify(body)).not.toContain('hunter2');
  });

  it('includes the error message and stack outside production to help debugging', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.stubEnv('NODE_ENV', 'development');
    const res = await withErrorHandling(() => {
      throw new Error('boom');
    })();
    const body = await res.json();
    expect(body.error.details.message).toBe('boom');
    expect(body.error.details.stack).toBeTypeOf('string');
  });

  it('catches async rejections too', async () => {
    const res = await withErrorHandling(async () => {
      await Promise.resolve();
      throw notFound();
    })();
    expect(res.status).toBe(404);
  });

  it('passes route arguments through to the handler', async () => {
    const handler = withErrorHandling(
      async (_req: Request, ctx: { params: Promise<{ id: string }> }) =>
        ok({ id: (await ctx.params).id }),
    );
    const res = await handler(new Request('http://x/'), { params: Promise.resolve({ id: 'abc' }) });
    expect(await res.json()).toEqual({ id: 'abc' });
  });
});

describe('readJson / readQuery', () => {
  const schema = z.object({ name: z.string() });

  it('returns parsed, validated data', async () => {
    const req = new Request('http://x/', { method: 'POST', body: JSON.stringify({ name: 'MLR' }) });
    await expect(readJson(req, schema)).resolves.toEqual({ name: 'MLR' });
  });

  it('throws INVALID_JSON for a broken body', async () => {
    const req = new Request('http://x/', { method: 'POST', body: '{not json' });
    await expect(readJson(req, schema)).rejects.toMatchObject({
      code: 'INVALID_JSON',
      status: 400,
    });
  });

  it('throws VALIDATION_ERROR for a body that fails the schema', async () => {
    const req = new Request('http://x/', { method: 'POST', body: JSON.stringify({ name: 1 }) });
    await expect(readJson(req, schema)).rejects.toMatchObject({
      code: 'VALIDATION_ERROR',
      status: 400,
    });
  });

  it('validates query parameters', () => {
    const q = z.object({ limit: z.coerce.number().int().max(100) });
    expect(readQuery(new Request('http://x/?limit=20'), q)).toEqual({ limit: 20 });
    expect(() => readQuery(new Request('http://x/?limit=500'), q)).toThrowError(
      expect.objectContaining({ code: 'VALIDATION_ERROR' }),
    );
  });
});

describe('request ids and body limits', () => {
  it('returns X-Request-Id: a sane incoming id is kept, otherwise a new one', async () => {
    const handler = withErrorHandling<[Request]>(async () => ok({}));
    const kept = await handler(
      new Request('http://x/a', { headers: { 'x-request-id': 'abc12345-req' } }),
    );
    expect(kept.headers.get('x-request-id')).toBe('abc12345-req');
    const fresh = await handler(
      new Request('http://x/a', { headers: { 'x-request-id': 'bad id!' } }),
    );
    expect(fresh.headers.get('x-request-id')).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('logs an unexpected error once, as JSON with the request id and path', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const res = await withErrorHandling<[Request]>(async () => {
      throw new Error('boom');
    })(
      new Request('http://x/api/v1/thing', {
        method: 'POST',
        headers: { 'x-request-id': 'req-00000001' },
      }),
    );
    expect(res.status).toBe(500);
    expect(spy).toHaveBeenCalledTimes(1);
    const line = JSON.parse(spy.mock.calls[0]![0] as string);
    expect(line).toMatchObject({
      level: 'error',
      scope: 'unhandled',
      msg: 'boom',
      requestId: 'req-00000001',
      method: 'POST',
      path: '/api/v1/thing',
      error: { name: 'Error', message: 'boom' },
    });
  });

  it('expected errors are not logged', async () => {
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await withErrorHandling(() => {
      throw notFound('Thing');
    })();
    expect(spy).not.toHaveBeenCalled();
  });

  it('refuses JSON bodies over the limit, declared or streamed', async () => {
    const schema = z.object({ a: z.string() });
    const big = JSON.stringify({ a: 'x'.repeat(300 * 1024) });
    await expect(
      readJson(new Request('http://x', { method: 'POST', body: big }), schema),
    ).rejects.toMatchObject({
      status: 413,
      code: 'PAYLOAD_TOO_LARGE',
    });
    const declared = new Request('http://x', {
      method: 'POST',
      body: '{"a":"b"}',
      headers: { 'content-length': String(10 * 1024 * 1024) },
    });
    await expect(readJson(declared, schema)).rejects.toMatchObject({ status: 413 });
    const fine = new Request('http://x', {
      method: 'POST',
      body: JSON.stringify({ a: 'é'.repeat(100) }),
    });
    expect(await readJson(fine, schema)).toEqual({ a: 'é'.repeat(100) });
  });
});

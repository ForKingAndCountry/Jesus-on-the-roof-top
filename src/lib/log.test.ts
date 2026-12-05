import { describe, expect, it } from 'vitest';
import { formatLine, requestIdFrom, runWithRequest, serializeError } from './log';

const now = new Date('2026-12-05T10:00:00.000Z');

describe('structured log lines', () => {
  it('splits "[scope] message" and attaches the first error', () => {
    const line = JSON.parse(formatLine('error', ['[events] flush stopped', new Error('x')], now));
    expect(line).toMatchObject({
      level: 'error',
      time: '2026-12-05T10:00:00.000Z',
      scope: 'events',
      msg: 'flush stopped',
      error: { name: 'Error', message: 'x' },
    });
  });

  it('keeps extra values under data, and plain messages without a scope', () => {
    expect(JSON.parse(formatLine('info', ['hello', 'm1', { n: 2 }], now))).toMatchObject({
      msg: 'hello',
      data: ['m1', { n: 2 }],
    });
    expect(JSON.parse(formatLine('warn', ['[settings] invalid'], now)).data).toBeUndefined();
  });

  it('adds the request context inside a request (also after awaits)', async () => {
    const line = await runWithRequest(
      { requestId: 'r-12345678', method: 'GET', path: '/p' },
      async () => {
        await new Promise((r) => setTimeout(r, 1));
        return JSON.parse(formatLine('info', ['[x] y'], now));
      },
    );
    expect(line).toMatchObject({ requestId: 'r-12345678', method: 'GET', path: '/p' });
    expect(JSON.parse(formatLine('info', ['[x] y'], now)).requestId).toBeUndefined();
  });

  it('serialises error codes and causes, and survives circular data', () => {
    const e = Object.assign(new Error('outer', { cause: new Error('inner') }), { code: 'P2002' });
    expect(serializeError(e)).toMatchObject({ code: 'P2002', cause: { message: 'inner' } });
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(() => formatLine('error', ['[x] y', circular], now)).not.toThrow();
  });

  it('request ids: incoming x-request-id or x-vercel-id when sane, else a UUID', () => {
    expect(
      requestIdFrom(new Headers({ 'x-vercel-id': 'fra1::abcd1-1733390000000-0123456789ab' })),
    ).toBe('fra1::abcd1-1733390000000-0123456789ab');
    expect(requestIdFrom(new Headers({ 'x-request-id': '<script>' }))).toMatch(/^[0-9a-f-]{36}$/);
  });
});

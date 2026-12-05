import { z } from 'zod';
import { PERMISSIONS } from '@/lib/auth/permissions';
import { OPERATIONS, type Auth, type Operation } from './operations';

/**
 * The OpenAPI 3.1 document, generated from OPERATIONS and their Zod schemas with Zod's own
 * z.toJSONSchema (OpenAPI 3.1 uses the same JSON Schema dialect, so no converter library is
 * needed). Request schemas are exactly what the routes validate; responses are described in
 * words with links to docs/*.md, plus the shared error shape.
 */
type JsonSchema = Record<string, unknown>;

const STATUS_TEXT: Record<number, string> = {
  400: 'Invalid input (VALIDATION_ERROR, INVALID_JSON, TOKEN_INVALID…)',
  401: 'Not signed in, session ended, or account inactive',
  403: 'Signed in without the needed role, 2FA not set up, or a foreign Origin',
  404: 'Not found',
  409: 'Conflicts with the current state (e.g. INVALID_TRANSITION, LAST_SUPER_ADMIN)',
  413: 'Body too large',
  422: 'Breaks a business rule (e.g. not ready to submit)',
  429: 'Rate limited',
  502: 'An external service failed (e.g. email)',
};

function toSchema(schema: z.ZodType): JsonSchema {
  const json = z.toJSONSchema(schema, {
    io: 'input',
    target: 'draft-2020-12',
    // Transforms and preprocessors have no JSON Schema; show them as "any" instead of failing.
    unrepresentable: 'any',
  }) as JsonSchema;
  delete json.$schema;
  return json;
}

function queryParameters(schema: z.ZodType) {
  const json = toSchema(schema);
  const props = (json.properties ?? {}) as Record<string, JsonSchema>;
  const required = new Set((json.required as string[] | undefined) ?? []);
  return Object.entries(props).map(([name, s]) => ({
    name,
    in: 'query',
    required: required.has(name) && s.default === undefined,
    schema: s,
    ...(typeof s.description === 'string' ? { description: s.description } : {}),
  }));
}

const pathParameters = (path: string) =>
  [...path.matchAll(/\{(\w+)\}/g)].map((m) => ({
    name: m[1],
    in: 'path',
    required: true,
    schema: { type: 'string' },
  }));

function authText(auth: Auth): string {
  if (auth.kind === 'public') return `Public${auth.note ? ` (${auth.note})` : ''}.`;
  if (auth.kind === 'qstash') return 'QStash only: requests must carry a valid Upstash-Signature.';
  const who =
    auth.permission === 'signed-in'
      ? 'Any signed-in admin'
      : `Permission \`${auth.permission}\` (${PERMISSIONS[auth.permission]} or above)`;
  return `${who}${auth.note ? `; ${auth.note}` : ''}.`;
}

function operation(op: Operation) {
  const responses: Record<string, unknown> = {
    [op.success.status]:
      op.success.status === 204
        ? { description: op.success.description }
        : {
            description: op.success.description,
            content: { [op.success.contentType ?? 'application/json']: {} },
          },
  };
  const errors = new Set(op.errors ?? []);
  if (op.auth.kind === 'admin') {
    errors.add(401);
    errors.add(403);
  }
  if (op.auth.kind === 'qstash') errors.add(401);
  if (op.body) errors.add(400);
  for (const status of [...errors].sort()) {
    responses[status] = {
      description: STATUS_TEXT[status] ?? 'Error',
      content: { 'application/json': { schema: { $ref: '#/components/schemas/Error' } } },
    };
  }
  return {
    tags: [op.tag],
    summary: op.summary,
    description: [op.description, `**Access:** ${authText(op.auth)}`].filter(Boolean).join('\n\n'),
    operationId: `${op.method}${op.path.replace(/^\/api\/v1/, '').replace(/[^A-Za-z0-9]+(\w)?/g, (_, c: string | undefined) => (c ? c.toUpperCase() : ''))}`,
    parameters: [...pathParameters(op.path), ...(op.query ? queryParameters(op.query) : [])],
    ...(op.body
      ? {
          requestBody: {
            required: true,
            content: { 'application/json': { schema: toSchema(op.body) } },
          },
        }
      : {}),
    responses,
    security:
      op.auth.kind === 'admin'
        ? [{ adminSession: [] }]
        : op.auth.kind === 'qstash'
          ? [{ qstashSignature: [] }]
          : [],
  };
}

export function buildOpenApi(opts: { serverUrl: string; version: string }) {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const op of OPERATIONS) {
    (paths[op.path] ??= {})[op.method] = operation(op);
  }
  return {
    openapi: '3.1.0',
    info: {
      title: 'Jesus on the Rooftop API',
      version: opts.version,
      description: [
        'Backend for the share pages and the admin. Conventions: JSON bodies; errors are `{ "error": { "code", "message", "details?" } }`; lists use cursor pagination (`?cursor=&limit=` → `{ items, nextCursor }`); every response has `X-Request-Id` and `X-Server-Time`.',
        'Admin endpoints need a session cookie from `/admin/auth/sign-in/email` and 2FA. Detailed behaviour is in the repository docs (docs/*.md).',
      ].join('\n\n'),
    },
    servers: [{ url: opts.serverUrl }],
    tags: [...new Set(OPERATIONS.map((o) => o.tag))].map((name) => ({ name })),
    paths,
    components: {
      schemas: {
        Error: {
          type: 'object',
          required: ['error'],
          properties: {
            error: {
              type: 'object',
              required: ['code', 'message'],
              properties: {
                code: { type: 'string', examples: ['VALIDATION_ERROR'] },
                message: { type: 'string' },
                details: {},
              },
            },
          },
        },
      },
      securitySchemes: {
        adminSession: {
          type: 'apiKey',
          in: 'cookie',
          name: 'better-auth.session_token',
          description: 'Set by sign-in. Named `__Secure-better-auth.session_token` over HTTPS.',
        },
        qstashSignature: { type: 'apiKey', in: 'header', name: 'Upstash-Signature' },
      },
    },
  };
}

export type OpenApiDocument = ReturnType<typeof buildOpenApi>;

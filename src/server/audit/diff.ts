/**
 * Before/after diff for audit entries: keep only the fields that changed, and never store
 * secrets. Values are JSON-normalised (Dates → ISO strings) so they compare and store cleanly.
 */

/** Field names whose values must never reach the audit log. */
const SENSITIVE = /pass(word)?|secret|token|backup_?codes|hash/i;

export const REDACTED = '[redacted]';

type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

/** JSON-safe copy with sensitive keys redacted (deep). */
export function sanitize(value: unknown): Json {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return value.toISOString();
  if (Array.isArray(value)) return value.map(sanitize);
  if (typeof value === 'bigint') return value.toString();
  if (typeof value === 'object') {
    const out: JsonObject = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (v === undefined) continue;
      out[k] = SENSITIVE.test(k) ? REDACTED : sanitize(v);
    }
    return out;
  }
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'boolean') {
    return value;
  }
  return String(value);
}

const same = (a: Json | undefined, b: Json | undefined) => JSON.stringify(a) === JSON.stringify(b);

/**
 * Changed fields only. For a create pass before = null; for a delete pass after = null
 * (the whole object is kept on the side that exists).
 */
export function auditDiff(
  before: object | null | undefined,
  after: object | null | undefined,
): { before: JsonObject | null; after: JsonObject | null } {
  const b = before ? (sanitize(before) as JsonObject) : null;
  const a = after ? (sanitize(after) as JsonObject) : null;
  if (!b || !a) return { before: b, after: a };

  const changedBefore: JsonObject = {};
  const changedAfter: JsonObject = {};
  for (const key of new Set([...Object.keys(b), ...Object.keys(a)])) {
    if (key === 'updatedAt') continue; // always changes; noise in the log
    if (!same(b[key], a[key])) {
      changedBefore[key] = b[key] ?? null;
      changedAfter[key] = a[key] ?? null;
    }
  }
  return { before: changedBefore, after: changedAfter };
}

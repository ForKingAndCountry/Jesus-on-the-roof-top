import type { OpenApiDocument } from './spec';

/**
 * The admin API reference page: plain server-rendered HTML from the OpenAPI document, with no
 * external scripts or styles (so its Content-Security-Policy can stay strict).
 */
const esc = (s: unknown) =>
  String(s).replace(
    /[&<>"']/g,
    (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!,
  );

/** `code` and **bold** from the descriptions; everything else escaped. */
const md = (s: string) =>
  esc(s)
    .replace(/`([^`]+)`/g, '<code>$1</code>')
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/\n\n/g, '</p><p>');

type Op = {
  tags: string[];
  summary: string;
  description: string;
  parameters: { name: string; in: string; required: boolean; schema: unknown }[];
  requestBody?: { content: Record<string, { schema: unknown }> };
  responses: Record<string, { description: string }>;
};

export function renderDocsPage(doc: OpenApiDocument): string {
  const byTag = new Map<string, string[]>();
  for (const [path, methods] of Object.entries(doc.paths)) {
    for (const [method, raw] of Object.entries(methods)) {
      const op = raw as Op;
      const id = `${method}-${path}`.replace(/[^A-Za-z0-9]+/g, '-');
      const params = op.parameters.length
        ? `<table><tr><th>Parameter</th><th>In</th><th>Schema</th></tr>${op.parameters
            .map(
              (p) =>
                `<tr><td><code>${esc(p.name)}</code>${p.required ? ' *' : ''}</td><td>${esc(p.in)}</td><td><code>${esc(JSON.stringify(p.schema))}</code></td></tr>`,
            )
            .join('')}</table>`
        : '';
      const body = op.requestBody
        ? `<details><summary>Request body</summary><pre>${esc(
            JSON.stringify(op.requestBody.content['application/json']?.schema, null, 2),
          )}</pre></details>`
        : '';
      const responses = `<ul class="res">${Object.entries(op.responses)
        .map(([status, r]) => `<li><b>${esc(status)}</b> ${esc(r.description)}</li>`)
        .join('')}</ul>`;
      const html = `<section id="${id}"><h3><span class="m ${method}">${method.toUpperCase()}</span> <code>${esc(path)}</code></h3>
<p class="sum">${esc(op.summary)}</p><p>${md(op.description)}</p>${params}${body}${responses}</section>`;
      const tag = op.tags[0] ?? 'Other';
      byTag.set(tag, [...(byTag.get(tag) ?? []), html]);
    }
  }
  const nav = [...byTag.keys()]
    .map((t) => `<a href="#tag-${esc(t.replace(/\W+/g, '-'))}">${esc(t)}</a>`)
    .join('');
  const sections = [...byTag.entries()]
    .map(
      ([t, ops]) => `<h2 id="tag-${esc(t.replace(/\W+/g, '-'))}">${esc(t)}</h2>${ops.join('\n')}`,
    )
    .join('\n');
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(doc.info.title)} ${esc(doc.info.version)}</title>
<style>
:root{color-scheme:light dark;--fg:#1f2933;--muted:#52606d;--bg:#fff;--card:#f4f5f7;--line:#d9dee4}
@media (prefers-color-scheme:dark){:root{--fg:#e4e7eb;--muted:#9aa5b1;--bg:#12161b;--card:#1c2128;--line:#2d333b}}
body{margin:0;font:15px/1.5 system-ui,sans-serif;color:var(--fg);background:var(--bg)}
header{padding:16px;border-bottom:1px solid var(--line)}main{max-width:960px;margin:0 auto;padding:0 16px 48px}
nav{display:flex;flex-wrap:wrap;gap:8px 16px;margin-top:8px}nav a{color:inherit}
h2{margin-top:40px;border-bottom:1px solid var(--line);padding-bottom:4px}
section{background:var(--card);border-radius:8px;padding:12px 16px;margin:12px 0}
h3{margin:0;font-size:15px;overflow-wrap:anywhere}.sum{font-weight:600;margin:6px 0}
.m{display:inline-block;min-width:56px;text-align:center;border-radius:4px;padding:1px 6px;font-size:12px;color:#fff}
.get{background:#1f6f43}.post{background:#1f4e8c}.patch{background:#8c5a1f}.put{background:#6b3fa0}.delete{background:#a12a2a}
table{border-collapse:collapse;width:100%;font-size:13px;margin:8px 0;display:block;overflow-x:auto}
td,th{border:1px solid var(--line);padding:4px 6px;text-align:left;vertical-align:top}
pre{overflow-x:auto;font-size:12px;background:var(--bg);padding:8px;border-radius:6px}
code{font-size:13px;overflow-wrap:anywhere}.res{margin:6px 0;padding-left:18px;color:var(--muted)}
</style></head>
<body><header><strong>${esc(doc.info.title)}</strong> · ${esc(doc.info.version)} · <a href="/api/v1/openapi.json">openapi.json</a><nav>${nav}</nav></header>
<main><p>${md(doc.info.description)}</p>${sections}</main></body></html>`;
}

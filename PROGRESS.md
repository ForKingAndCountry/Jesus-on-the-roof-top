# PROGRESS — Jesus on the Rooftop backend

Built one module per session from [docs/build-prompts.md](docs/build-prompts.md). Read this file
first in every session. Don't redo finished modules.

## Module checklist

- [x] **0 — Project setup** (2026-12-03)
- [ ] 1 — Database schema (Prisma + Neon)
- [ ] 2 — Admin sign-in, roles, audit log
- [ ] 3 — Campaigns
- [ ] 4 — Media upload (Cloudinary, optional R2)
- [ ] 5 — Mobilisations, variants, approval
- [ ] 6 — Scheduling, publish, unpublish (QStash)
- [ ] 7 — Public API
- [ ] 8 — Platforms and settings
- [ ] 9 — Event tracking and rate limiting
- [ ] 10 — Statistics and export
- [ ] 11 — Admin users and invitations
- [ ] 12 — Hardening, docs, deployment

## Module log

### Module 0 — Project setup (2026-12-03)

Built: Next.js App Router project (TypeScript strict, `src/`), ESLint (flat config) + Prettier,
Vitest, tsx; `src/lib/env.ts` (Zod-validated env, checked at server start via
`src/instrumentation.ts`), `src/lib/errors.ts` (AppError + helpers), `src/lib/http.ts`
(`ok/created/accepted/noContent`, `withErrorHandling`, `readJson`, `readQuery`),
`GET /api/v1/health`, `src/server/README.md`, GitHub Actions CI (lint, typecheck, test),
`.env.example`, JSON 404 catch-all for unknown `/api/v1/*` paths.

Verified: typecheck, lint, 26 tests, Prettier all pass; dev server returns health 200 with
`X-Server-Time`; blank `APP_BASE_URL` stops startup with a clear list of problems.

Note: this machine runs Node 25 (works, but Vitest warns). Install Node 22 or 24 LTS to match CI
and Vercel.

## Decisions

| #   | Date       | Decision                                                                                                                                                                                                    | Why                                                                                                                                   |
| --- | ---------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | 2026-12-03 | Target **Node 22 LTS** (`.nvmrc`, `engines >=22`), not Node 20.                                                                                                                                             | Node 20 reached end-of-life in April 2026 (no security fixes). Vercel supports 22. Code is the same either way.                       |
| D2  | 2026-12-03 | The build-prompts stack (Cloudinary, QStash, Upstash Redis, Better Auth, Resend, Vercel) replaces the spec's (Sharp, BullMQ, Auth.js, Cloudflare CDN). See the table at the end of `docs/build-prompts.md`. | Free tiers + serverless hosting.                                                                                                      |
| D3  | 2026-12-03 | Only `APP_BASE_URL` is required in Module 0; other env vars are optional until the module that uses them, and are made required then (comment in `env.ts` / `.env.example` says which module).              | Lets the project boot before every account exists.                                                                                    |
| D4  | 2026-12-03 | Empty env values (`FOO=`) count as unset.                                                                                                                                                                   | `.env.example` is copied with blanks; blanks must not pass validation as real values.                                                 |
| D5  | 2026-12-03 | Env is validated at startup in `src/instrumentation.ts` (exits with a list of every problem) and lazily via `getEnv()`.                                                                                     | Clear failure at boot instead of on the first request.                                                                                |
| D6  | 2026-12-03 | Validation errors return `details` as a flat list `[{ path, code, message }]`. Unknown errors return 500 `INTERNAL_ERROR`; message/stack included in `details` only outside production.                     | Easy for the admin UI to map to form fields; no leaks in production.                                                                  |
| D7  | 2026-12-03 | `withErrorHandling` adds `X-Server-Time` to **every** response, including errors and redirects.                                                                                                             | Clients correct their countdown clocks from any response (spec: clock safety).                                                        |
| D8  | 2026-12-03 | Health `version` = `package.json` version, plus `+<7-char SHA>` when `VERCEL_GIT_COMMIT_SHA` is set.                                                                                                        | Shows exactly which deploy is running.                                                                                                |
| D9  | 2026-12-03 | Project scaffolded by hand rather than `create-next-app`.                                                                                                                                                   | The folder wasn't empty; also avoids demo files.                                                                                      |
| D10 | 2026-12-03 | Versions: Next 16.4, React 19.3, Zod 4.6, Vitest 5, pnpm 12.26 (`packageManager`). **TypeScript pinned to 6.0** (not 7) and **ESLint pinned to 9** (not 10).                                                | `typescript-eslint` supports TS < 6.1; `eslint-config-next`'s React/import plugins don't support ESLint 10 yet. Revisit when they do. |
| D11 | 2026-12-03 | esbuild's install script allowed in `pnpm-workspace.yaml` (`allowBuilds`).                                                                                                                                  | Vitest and tsx need the esbuild binary; pnpm blocks build scripts by default.                                                         |
| D12 | 2026-12-03 | Catch-all `src/app/api/v1/[...path]/route.ts` returns JSON 404 `NOT_FOUND` for unknown API paths.                                                                                                           | API clients always get the standard error shape, never Next's HTML 404 page.                                                          |

## Open questions for the owner

- Cloudflare in front of Vercel, or Vercel's CDN only? (Default: Vercel only; `/current` cache of
  30 s keeps unpublish within 60 s without an active purge.)
- Ask Vercel whether the Hobby plan applies before public launch (see build-prompts note 2).

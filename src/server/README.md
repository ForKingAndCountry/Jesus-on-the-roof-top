# src/server — business logic by module

Route handlers in `src/app/api/v1/**/route.ts` stay thin: validate input, check auth/role, call a
service here, return JSON. Each module folder holds:

- `service.ts`: business rules
- `repo.ts`: Prisma queries
- `schemas.ts`: Zod input/output schemas
- `*.test.ts`: tests for rules and permissions

## Planned modules

| #   | Folder(s)                 | Module                                                        |
| --- | ------------------------- | ------------------------------------------------------------- |
| 0   | `src/lib/`                | Project setup: env, errors, HTTP helpers, health              |
| 1   | `prisma/`                 | Database schema (Prisma + Neon), seed                         |
| 2   | `auth/`, `audit/`         | Admin sign-in with 2FA, roles, audit log                      |
| 3   | `campaigns/`              | Campaigns and call-to-action resolution                       |
| 4   | `media/`                  | Cloudinary uploads, renditions, optional R2 delivery          |
| 5   | `mobilisations/`          | Mobilisations, variants, media items, lifecycle, approval     |
| 6   | `scheduling/`             | QStash go-live/end jobs, publish now, unpublish, `isLive()`   |
| 7   | `public/`                 | Public API: `/current`, slugs, campaign pages, share metadata |
| 8   | `platforms/`, `settings/` | Share platforms and methods, site settings                    |
| 9   | `events/`                 | Visit/share event intake, rate limits, Redis counters, flush  |
| 10  | `stats/`                  | Dashboard stats and CSV export                                |
| 11  | `users/`                  | Admin invitations, roles, deactivation, password reset        |
| 12  | —                         | Hardening, OpenAPI, monitoring, deployment                    |

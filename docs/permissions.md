# Admin roles and permissions

The code copy of this matrix is `PERMISSIONS` in
[src/lib/auth/permissions.ts](../src/lib/auth/permissions.ts); a test fails if the two drift
apart. Every admin endpoint checks it **on the server** with `requireAdmin()`; hiding a button in
the UI is never the only check.

Roles are cumulative: **analyst < editor < approver < super admin**. Each role can do everything
the roles to its left can. One person may hold several roles.

| Permission              | What it covers                                                        | Analyst | Editor | Approver | Super admin |
| ----------------------- | --------------------------------------------------------------------- | :-----: | :----: | :------: | :---------: |
| `admin.read`            | Read admin screens: campaigns, mobilisations, previews, comments      |    ✓    |   ✓    |    ✓     |      ✓      |
| `stats.read`            | Dashboards and CSV export                                             |    ✓    |   ✓    |    ✓     |      ✓      |
| `campaign.write`        | Create and edit campaigns                                             |         |   ✓    |    ✓     |      ✓      |
| `mobilisation.write`    | Create, edit (draft, in review, scheduled) and duplicate              |         |   ✓    |    ✓     |      ✓      |
| `mobilisation.submit`   | Submit for review                                                     |         |   ✓    |    ✓     |      ✓      |
| `upload.write`          | Upload images                                                         |         |   ✓    |    ✓     |      ✓      |
| `campaign.archive`      | Archive / unarchive campaigns                                         |         |        |    ✓     |      ✓      |
| `mobilisation.approve`  | Approve, or return with a comment                                     |         |        |    ✓     |      ✓      |
| `mobilisation.publish`  | Publish now, unpublish                                                |         |        |    ✓     |      ✓      |
| `mobilisation.editLive` | Edit a live mobilisation (always audit-logged)                        |         |        |    ✓     |      ✓      |
| `mobilisation.delete`   | Delete a mobilisation (drafts only)                                   |         |        |          |      ✓      |
| `users.manage`          | Invite admins, change roles, deactivate, unlock (docs/admin-users.md) |         |        |          |      ✓      |
| `platforms.manage`      | Share buttons: on/off, order, labels, methods                         |         |        |          |      ✓      |
| `settings.manage`       | Platform settings (approval on/off, notices…)                         |         |        |          |      ✓      |
| `audit.read`            | Audit log                                                             |         |        |          |      ✓      |

## Two-factor and session rules (apply to every role)

- Two-factor (authenticator app, TOTP) is **required**. An admin who has not set it up can only
  call `GET /api/v1/admin/me` and the two-factor setup endpoints; every other admin endpoint
  returns `403 TWO_FACTOR_SETUP_REQUIRED`.
- Sessions end after **30 minutes** without activity (the session expires: `401 UNAUTHORIZED`)
  and at most **8 hours** after sign-in, however active (`401 SESSION_EXPIRED`).
- **5 failed sign-ins** lock the account for **15 minutes** (`429 ACCOUNT_LOCKED`).
- Deactivated admins can't sign in, and their existing sessions stop working at once.

## Scopes

Each role assignment has a scope: `global` (Phase 1) or, later, a `region` or `campaign`. A global
role satisfies every check; a scoped role only satisfies checks for that same region or
campaign, and never a global action. `requireAdmin()` already accepts a scope argument, so
regional coordinators can be added without changing the permission model.

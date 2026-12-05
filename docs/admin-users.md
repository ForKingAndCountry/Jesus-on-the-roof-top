# Admin users, invitations and password reset (Module 11)

## Endpoints

Super admin only (`users.manage`) unless marked public. Every change is audit-logged.

| Endpoint                                                  | What it does                                                                 |
| --------------------------------------------------------- | ---------------------------------------------------------------------------- |
| `GET /api/v1/admin/users?status=&cursor=&limit=`          | Admins, newest first: roles, status, 2FA set up, last sign-in, invite expiry |
| `POST /api/v1/admin/users/invite`                         | `{ email, name, roles[] }` → invited admin + email with a 72-hour link       |
| `POST /api/v1/admin/users/invite/{id}/resend`             | New link (the old one stops working), new 72 hours                           |
| `DELETE /api/v1/admin/users/invite/{id}`                  | Withdraw a pending invitation (the invited admin is deleted)                 |
| `PATCH /api/v1/admin/users/{id}/roles`                    | `{ roles[] }` replaces the admin's roles                                     |
| `POST /api/v1/admin/users/{id}/deactivate`                | Status `deactivated`; all their sessions are deleted at once                 |
| `POST /api/v1/admin/users/{id}/reactivate`                | Back to `active` (same password and authenticator)                           |
| `POST /api/v1/admin/users/{id}/unlock`                    | Lift a sign-in lockout (5 wrong passwords → 15 minutes) early                |
| `POST /api/v1/admin/auth/accept-invite` (public)          | `{ token, password }` → active, signed in, must set up 2FA                   |
| `POST /api/v1/admin/auth/request-password-reset` (public) | `{ email }` → always 200, same body                                          |
| `POST /api/v1/admin/auth/reset-password` (public)         | `{ token, password }` → new password, signed out everywhere                  |

Roles are given as names (`"editor"`) or scoped (`{ "role": "editor", "scopeType": "campaign",
"scopeId": "<campaign id>" }`; `region` takes a region id). `super_admin` is always global.
Repeated roles are stored once; region and campaign ids must exist.

## Rules

- **Nobody changes their own roles or deactivates themselves** (403 `CANNOT_CHANGE_OWN_ROLES`,
  `CANNOT_DEACTIVATE_SELF`).
- **The last active super admin stays** (409 `LAST_SUPER_ADMIN`): no deactivation or role change
  may leave zero active admins with a global `super_admin` role. Role changes and deactivations
  take a Postgres advisory lock for the transaction, so two super admins can't remove each other
  at the same moment.
- Role changes take effect on the admin's next request (roles are read on every request).
- Deactivation deletes every session (signed out everywhere immediately) and cancels any reset
  link. Sign-in is refused while deactivated (`ACCOUNT_INACTIVE`).
- Only invited admins can be resent or withdrawn (409 `NOT_INVITED`); only active ones
  deactivated (409 `NOT_ACTIVE`); only deactivated ones reactivated (409 `NOT_DEACTIVATED`).
- Inviting an existing address: 409 `INVITE_PENDING` (resend instead) or `ADMIN_EXISTS`.

## Links (invitations and resets)

- A link holds 32 random bytes. The database keeps only its SHA-256 (in `verifications`,
  identifier `admin-invite:<hash>` or `admin-reset:<hash>`, value = admin id).
- **Single use:** using a link deletes its row in the same transaction as the change; a second
  use, or a race between two uses, gets 400 `TOKEN_INVALID`. Expired: 400 `TOKEN_EXPIRED`.
- One live link per admin and purpose: a new one replaces the old.
- Invitations last **72 hours**, reset links **1 hour**.
- The token is in the URL fragment: `<APP_BASE_URL>/admin/accept-invite#token=…` and
  `<APP_BASE_URL>/admin/reset-password#token=…`. Browsers never send the fragment to a server or
  in a Referer header; the admin page reads it and POSTs it.

Better Auth's own reset endpoints stay disabled: they store the token in plain text.

## Accepting an invitation

1. `POST /admin/auth/accept-invite { token, password }` (12–128 characters).
2. The admin becomes `active`, the email counts as verified, and they are **signed in** (the
   response sets the session cookie; `signedIn: false` means sign in normally).
3. Every admin endpoint except `/admin/me` answers 403 `TWO_FACTOR_SETUP_REQUIRED` until they
   call `/admin/auth/two-factor/enable { password }` and `/two-factor/verify-totp { code }`.

## Password reset

- The request endpoint answers **200 with the same body** for any address, and does the lookup
  and the email after the response (`after()`), so neither the answer nor its timing reveals
  whether an admin exists. Only active admins with a password get an email; at most **3 reset
  emails per address per hour**.
- Resetting sets the new password, **deletes every session** and clears the sign-in lockout.
  2FA is unchanged: signing in still needs the authenticator code.

Public endpoints: **10 requests per minute per IP** (keyed by an HMAC of the IP), failing open if
Redis is down; Better Auth's own limits still apply to sign-in.

## Email (Resend)

- Sent through Resend's REST API with `fetch` (no extra package). Set `RESEND_API_KEY` and
  `EMAIL_FROM` (an address on a domain verified in Resend, e.g.
  `Jesus on the Rooftop <no-reply@your-domain>`).
- Without them: in development the email is printed to the server console (the link in it is
  real, so keep that console private); in production sending fails with 503
  `EMAIL_NOT_CONFIGURED`. If an invitation's email fails, the invite is still created and the
  response has `emailSent: false`; use resend.
- Templates (`src/server/users/emails.ts`): plain HTML with inline styles plus a text version,
  platform name, button and copyable link, expiry in UTC; every value escaped.

## Examples

```bash
# Invite (signed in as a super admin; jar.txt holds the session cookie)
curl -b jar.txt -X POST http://localhost:3000/api/v1/admin/users/invite \
  -H 'content-type: application/json' -H 'origin: http://localhost:3000' \
  -d '{"email":"new.editor@example.org","name":"New Editor","roles":["editor"]}'

# Accept (the token comes from the email link's #token=…)
curl -c new.cookies -X POST http://localhost:3000/api/v1/admin/auth/accept-invite \
  -H 'content-type: application/json' -H 'origin: http://localhost:3000' \
  -d '{"token":"<token>","password":"a-long-new-passphrase"}'

# Change roles, deactivate
curl -b jar.txt -X PATCH http://localhost:3000/api/v1/admin/users/<id>/roles \
  -H 'content-type: application/json' -H 'origin: http://localhost:3000' -d '{"roles":["approver"]}'
curl -b jar.txt -X POST http://localhost:3000/api/v1/admin/users/<id>/deactivate -H 'origin: http://localhost:3000'

# Reset
curl -X POST http://localhost:3000/api/v1/admin/auth/request-password-reset \
  -H 'content-type: application/json' -d '{"email":"new.editor@example.org"}'
```

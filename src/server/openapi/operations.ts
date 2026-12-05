import { z } from 'zod';
import type { Permission } from '@/lib/auth/permissions';
import { paginationQuery } from '@/lib/pagination';
import { auditLogQuery } from '@/server/audit/schemas';
import {
  createCampaignBody,
  listCampaignsQuery,
  updateCampaignBody,
} from '@/server/campaigns/schemas';
import { MAX_BATCH, shareEvent, visitEvent } from '@/server/events/schemas';
import { completeUploadBody } from '@/server/media/schemas';
import {
  createMobilisationBody,
  createVariantBody,
  listMobilisationsQuery,
  previewQuery,
  returnBody,
  setMediaBody,
  updateMobilisationBody,
  updateVariantBody,
} from '@/server/mobilisations/schemas';
import { createPlatformBody, updatePlatformBody } from '@/server/platforms/schemas';
import { audienceQuery } from '@/server/public/audience';
import { endJobBody, goLiveJobBody, unpublishBody } from '@/server/scheduling/schemas';
import { updateSettingsBody } from '@/server/settings/schemas';
import { statsQuery } from '@/server/stats/schemas';
import {
  acceptInviteBody,
  inviteBody,
  requestResetBody,
  resetPasswordBody,
  rolesBody,
  usersQuery,
} from '@/server/users/schemas';

/**
 * Every API operation, with the Zod schemas the route really validates with. The OpenAPI
 * document (spec.ts) is generated from this list, and a test checks the list matches the route
 * files exactly, so the docs can't silently fall behind the code.
 */
export type Auth =
  | { kind: 'public'; note?: string }
  | { kind: 'admin'; permission: Permission | 'signed-in'; note?: string }
  | { kind: 'qstash' };

export type Operation = {
  method: 'get' | 'post' | 'put' | 'patch' | 'delete';
  /** OpenAPI path, e.g. /api/v1/admin/campaigns/{id} */
  path: string;
  tag: string;
  summary: string;
  description?: string;
  auth: Auth;
  query?: z.ZodType;
  body?: z.ZodType;
  /** Success status and what it returns (see the linked docs for the full shapes). */
  success: { status: 200 | 201 | 202 | 204; description: string; contentType?: string };
  /** Expected error statuses besides the auth ones (401/403 are added automatically). */
  errors?: number[];
  /** Better Auth endpoints: documented here, served by the catch-all route. */
  betterAuth?: true;
};

const admin = (permission: Permission | 'signed-in', note?: string): Auth => ({
  kind: 'admin',
  permission,
  note,
});
const PUBLIC: Auth = { kind: 'public' };

const eventsBody = (event: z.ZodType) =>
  z.union([
    event,
    z.array(event).min(1).max(MAX_BATCH),
    z.object({ events: z.array(event).min(1).max(MAX_BATCH) }),
  ]);

const ok = (description: string) => ({ status: 200 as const, description });
const created = (description: string) => ({ status: 201 as const, description });
const none = (description: string) => ({ status: 204 as const, description });
const csv = (description: string) => ({
  status: 200 as const,
  description,
  contentType: 'text/csv',
});

const A = '/api/v1/admin';

export const OPERATIONS: Operation[] = [
  // ───────────── Public ─────────────
  {
    method: 'get',
    path: '/api/v1/health',
    tag: 'Public',
    summary: 'Liveness check (status, server time, version)',
    auth: PUBLIC,
    success: ok('Status and version'),
  },
  {
    method: 'get',
    path: '/api/v1/current',
    tag: 'Public',
    summary: 'What to show now: live, next upcoming, or the latest past mobilisation',
    description:
      'Pass ?locale=&region= explicitly so the response is CDN-cacheable; without them the Accept-Language and geo headers are used and the response is private. See docs/public-api.md.',
    auth: PUBLIC,
    query: audienceQuery,
    success: ok('The current mobilisation (or none) with the matching variant'),
  },
  {
    method: 'get',
    path: '/api/v1/mobilisations/{slug}',
    tag: 'Public',
    summary: 'One public mobilisation by slug',
    auth: PUBLIC,
    query: audienceQuery,
    success: ok('Mobilisation with the matching variant'),
    errors: [404],
  },
  {
    method: 'get',
    path: '/api/v1/campaigns/{slug}',
    tag: 'Public',
    summary: 'A campaign and its public mobilisations',
    auth: PUBLIC,
    query: paginationQuery,
    success: ok('Campaign and a page of mobilisations'),
    errors: [404],
  },
  {
    method: 'get',
    path: '/api/v1/platforms',
    tag: 'Public',
    summary: 'Enabled share buttons in order, with their share methods',
    auth: PUBLIC,
    success: ok('Platforms'),
  },
  {
    method: 'get',
    path: '/api/v1/site',
    tag: 'Public',
    summary: 'Public site settings (notice, caption footer, defaults)',
    auth: PUBLIC,
    success: ok('Site settings'),
  },
  {
    method: 'post',
    path: '/api/v1/events/visit',
    tag: 'Events',
    summary: 'Record page visits (one, an array, or { events: [...] })',
    description:
      'JSON or text/plain (sendBeacon), at most 32 KB. Answers 202 at once; work happens after the response. 60 requests/min per IP. See docs/events.md.',
    auth: PUBLIC,
    body: eventsBody(visitEvent),
    success: { status: 202, description: 'Accepted count and per-event issues' },
    errors: [400, 413, 429],
  },
  {
    method: 'post',
    path: '/api/v1/events/share',
    tag: 'Events',
    summary: 'Record share taps and other taps (download, copy caption, CTA)',
    description: 'Same rules as /events/visit.',
    auth: PUBLIC,
    body: eventsBody(shareEvent),
    success: { status: 202, description: 'Accepted count and per-event issues' },
    errors: [400, 413, 429],
  },
  {
    method: 'get',
    path: '/api/v1/openapi.json',
    tag: 'Public',
    summary: 'This document',
    auth: PUBLIC,
    success: ok('OpenAPI 3.1 document'),
  },

  // ───────────── Admin sign-in (Better Auth + ours) ─────────────
  {
    method: 'post',
    path: `${A}/auth/sign-in/email`,
    tag: 'Admin sign-in',
    summary: 'Sign in with email and password',
    description:
      'Answers { twoFactorRedirect: true } when 2FA is set up; then call /two-factor/verify-totp. 5 wrong passwords lock the account for 15 minutes. Better Auth error shape.',
    auth: PUBLIC,
    body: z.object({ email: z.email(), password: z.string() }),
    success: ok('Session cookie, or a 2FA step'),
    errors: [401, 429],
    betterAuth: true,
  },
  {
    method: 'post',
    path: `${A}/auth/two-factor/verify-totp`,
    tag: 'Admin sign-in',
    summary: 'Complete sign-in (or first-time setup) with the 6-digit code',
    auth: PUBLIC,
    body: z.object({ code: z.string().regex(/^\d{6}$/) }),
    success: ok('Session cookie'),
    errors: [401, 429],
    betterAuth: true,
  },
  {
    method: 'post',
    path: `${A}/auth/two-factor/verify-backup-code`,
    tag: 'Admin sign-in',
    summary: 'Sign in with a backup code',
    auth: PUBLIC,
    body: z.object({ code: z.string() }),
    success: ok('Session cookie'),
    errors: [401, 429],
    betterAuth: true,
  },
  {
    method: 'post',
    path: `${A}/auth/two-factor/enable`,
    tag: 'Admin sign-in',
    summary: 'Start authenticator setup (signed in)',
    auth: admin('signed-in', '2FA not required yet'),
    body: z.object({ password: z.string() }),
    success: ok('{ totpURI, backupCodes }'),
    betterAuth: true,
  },
  {
    method: 'post',
    path: `${A}/auth/sign-out`,
    tag: 'Admin sign-in',
    summary: 'Sign out',
    auth: admin('signed-in'),
    success: ok('Session ended'),
    betterAuth: true,
  },
  {
    method: 'get',
    path: `${A}/auth/get-session`,
    tag: 'Admin sign-in',
    summary: 'Current Better Auth session',
    auth: admin('signed-in'),
    success: ok('Session or null'),
    betterAuth: true,
  },
  {
    method: 'post',
    path: `${A}/auth/accept-invite`,
    tag: 'Admin sign-in',
    summary: 'Accept an invitation: set a password, get signed in (2FA setup then required)',
    auth: { kind: 'public', note: 'single-use token, 10/min per IP' },
    body: acceptInviteBody,
    success: ok('Signed in; twoFactorSetupRequired'),
    errors: [400, 429],
  },
  {
    method: 'post',
    path: `${A}/auth/request-password-reset`,
    tag: 'Admin sign-in',
    summary: 'Email a password reset link (always 200)',
    auth: { kind: 'public', note: '10/min per IP; 3 emails/hour per address' },
    body: requestResetBody,
    success: ok('Same answer for every address'),
    errors: [400, 429],
  },
  {
    method: 'post',
    path: `${A}/auth/reset-password`,
    tag: 'Admin sign-in',
    summary: 'Set a new password from a reset link; signs out everywhere',
    auth: { kind: 'public', note: 'single-use token, 10/min per IP' },
    body: resetPasswordBody,
    success: ok('Password changed'),
    errors: [400, 429],
  },
  {
    method: 'get',
    path: `${A}/me`,
    tag: 'Admin',
    summary: 'The signed-in admin, roles and whether 2FA is set up',
    auth: admin('signed-in', 'works before 2FA setup'),
    success: ok('Admin'),
  },
  {
    method: 'get',
    path: `${A}/docs`,
    tag: 'Admin',
    summary: 'This API reference as a page',
    auth: admin('admin.read'),
    success: { status: 200, description: 'HTML page', contentType: 'text/html' },
  },
  {
    method: 'get',
    path: `${A}/audit-log`,
    tag: 'Admin',
    summary: 'Audit log, newest first',
    auth: admin('audit.read'),
    query: auditLogQuery,
    success: ok('Page of entries'),
  },

  // ───────────── Campaigns ─────────────
  {
    method: 'get',
    path: `${A}/campaigns`,
    tag: 'Campaigns',
    summary: 'List campaigns',
    auth: admin('admin.read'),
    query: listCampaignsQuery,
    success: ok('Page of campaigns'),
  },
  {
    method: 'post',
    path: `${A}/campaigns`,
    tag: 'Campaigns',
    summary: 'Create a campaign',
    auth: admin('campaign.write'),
    body: createCampaignBody,
    success: created('Campaign'),
    errors: [400, 409],
  },
  {
    method: 'get',
    path: `${A}/campaigns/{id}`,
    tag: 'Campaigns',
    summary: 'One campaign',
    auth: admin('admin.read'),
    success: ok('Campaign'),
    errors: [404],
  },
  {
    method: 'patch',
    path: `${A}/campaigns/{id}`,
    tag: 'Campaigns',
    summary: 'Edit a campaign',
    auth: admin('campaign.write'),
    body: updateCampaignBody,
    success: ok('Campaign'),
    errors: [400, 404, 409],
  },
  {
    method: 'post',
    path: `${A}/campaigns/{id}/archive`,
    tag: 'Campaigns',
    summary: 'Archive',
    auth: admin('campaign.archive'),
    success: ok('Campaign'),
    errors: [404, 409],
  },
  {
    method: 'post',
    path: `${A}/campaigns/{id}/unarchive`,
    tag: 'Campaigns',
    summary: 'Unarchive',
    auth: admin('campaign.archive'),
    success: ok('Campaign'),
    errors: [404, 409],
  },
  {
    method: 'get',
    path: `${A}/campaigns/{id}/stats`,
    tag: 'Stats',
    summary: 'Campaign statistics with a per-mobilisation table',
    description: 'See docs/stats.md. Cached 15 s.',
    auth: admin('stats.read', 'campaign-scoped roles allowed'),
    query: statsQuery,
    success: ok('Stats'),
    errors: [400, 404],
  },
  {
    method: 'get',
    path: `${A}/campaigns/{id}/stats.csv`,
    tag: 'Stats',
    summary: 'Raw events of the campaign as CSV (no personal data; audit-logged)',
    auth: admin('stats.read'),
    success: csv('Streamed CSV'),
    errors: [404],
  },

  // ───────────── Mobilisations ─────────────
  {
    method: 'get',
    path: `${A}/mobilisations`,
    tag: 'Mobilisations',
    summary: 'List mobilisations (with share counts)',
    auth: admin('admin.read'),
    query: listMobilisationsQuery,
    success: ok('Page of mobilisations'),
  },
  {
    method: 'post',
    path: `${A}/mobilisations`,
    tag: 'Mobilisations',
    summary: 'Create a draft',
    auth: admin('mobilisation.write'),
    body: createMobilisationBody,
    success: created('Mobilisation'),
    errors: [400, 409],
  },
  {
    method: 'get',
    path: `${A}/mobilisations/{id}`,
    tag: 'Mobilisations',
    summary: 'One mobilisation with variants, readiness and allowed actions',
    auth: admin('admin.read'),
    success: ok('Mobilisation'),
    errors: [404],
  },
  {
    method: 'patch',
    path: `${A}/mobilisations/{id}`,
    tag: 'Mobilisations',
    summary: 'Edit',
    auth: admin(
      'mobilisation.write',
      'editor+; editing a scheduled one sends it back to review when approval is on; live ones need approver+',
    ),
    body: updateMobilisationBody,
    success: ok('Mobilisation'),
    errors: [400, 404, 409],
  },
  {
    method: 'delete',
    path: `${A}/mobilisations/{id}`,
    tag: 'Mobilisations',
    summary: 'Delete a draft',
    auth: admin('mobilisation.delete', 'drafts only'),
    success: none('Deleted'),
    errors: [404, 409],
  },
  {
    method: 'post',
    path: `${A}/mobilisations/{id}/duplicate`,
    tag: 'Mobilisations',
    summary: 'Copy into a new draft',
    auth: admin('mobilisation.write'),
    success: created('New draft'),
    errors: [404],
  },
  {
    method: 'get',
    path: `${A}/mobilisations/{id}/preview`,
    tag: 'Mobilisations',
    summary: 'What the share page would show for a locale/region',
    auth: admin('admin.read'),
    query: previewQuery,
    success: ok('Preview'),
    errors: [404],
  },
  {
    method: 'get',
    path: `${A}/mobilisations/{id}/comments`,
    tag: 'Mobilisations',
    summary: 'Approval comments',
    auth: admin('admin.read'),
    query: paginationQuery,
    success: ok('Page of comments'),
    errors: [404],
  },
  {
    method: 'post',
    path: `${A}/mobilisations/{id}/submit`,
    tag: 'Approval',
    summary: 'Submit a draft for review',
    auth: admin('mobilisation.submit'),
    success: ok('Mobilisation'),
    errors: [404, 409, 422],
  },
  {
    method: 'post',
    path: `${A}/mobilisations/{id}/approve`,
    tag: 'Approval',
    summary: 'Approve (schedules it)',
    auth: admin('mobilisation.approve'),
    success: ok('Mobilisation'),
    errors: [404, 409, 422],
  },
  {
    method: 'post',
    path: `${A}/mobilisations/{id}/return`,
    tag: 'Approval',
    summary: 'Return to draft with a comment',
    auth: admin('mobilisation.approve'),
    body: returnBody,
    success: ok('Mobilisation'),
    errors: [400, 404, 409],
  },
  {
    method: 'post',
    path: `${A}/mobilisations/{id}/publish-now`,
    tag: 'Approval',
    summary: 'Go live now',
    auth: admin('mobilisation.publish'),
    success: ok('Mobilisation'),
    errors: [404, 409],
  },
  {
    method: 'post',
    path: `${A}/mobilisations/{id}/unpublish`,
    tag: 'Approval',
    summary: 'Take off the public site at once',
    auth: admin('mobilisation.publish'),
    body: unpublishBody,
    success: ok('Mobilisation'),
    errors: [400, 404, 409],
  },
  {
    method: 'post',
    path: `${A}/mobilisations/{id}/mirror`,
    tag: 'Approval',
    summary: 'Copy all images to R2 now (before a big moment)',
    description:
      'Lets MEDIA_DELIVERY be switched to r2 during a moment and serve mirrored files at once. Idempotent. See docs/runbook-moment.md.',
    auth: admin('mobilisation.publish'),
    success: ok('{ assets, mirrored, failed[], delivery }'),
    errors: [404, 503],
  },
  {
    method: 'get',
    path: `${A}/mobilisations/{id}/variants`,
    tag: 'Mobilisations',
    summary: 'Variants (locale/region versions)',
    auth: admin('admin.read'),
    success: ok('Variants'),
    errors: [404],
  },
  {
    method: 'post',
    path: `${A}/mobilisations/{id}/variants`,
    tag: 'Mobilisations',
    summary: 'Add a variant',
    auth: admin('mobilisation.write', 'same rules as editing the mobilisation'),
    body: createVariantBody,
    success: created('Variant'),
    errors: [400, 404, 409],
  },
  {
    method: 'patch',
    path: `${A}/mobilisations/{id}/variants/{variantId}`,
    tag: 'Mobilisations',
    summary: 'Edit a variant',
    auth: admin('mobilisation.write', 'same rules as editing the mobilisation'),
    body: updateVariantBody,
    success: ok('Variant'),
    errors: [400, 404, 409],
  },
  {
    method: 'delete',
    path: `${A}/mobilisations/{id}/variants/{variantId}`,
    tag: 'Mobilisations',
    summary: 'Remove a variant',
    auth: admin('mobilisation.write', 'same rules as editing the mobilisation'),
    success: ok('The mobilisation without the variant (not the default one)'),
    errors: [404, 409],
  },
  {
    method: 'put',
    path: `${A}/mobilisations/{id}/variants/{variantId}/media`,
    tag: 'Mobilisations',
    summary: "Set a variant's images",
    auth: admin('mobilisation.write', 'same rules as editing the mobilisation'),
    body: setMediaBody,
    success: ok('Variant'),
    errors: [400, 404, 409],
  },
  {
    method: 'get',
    path: `${A}/mobilisations/{id}/stats`,
    tag: 'Stats',
    summary: 'Mobilisation statistics (near real time)',
    description: 'See docs/stats.md. Cached 15 s.',
    auth: admin('stats.read'),
    query: statsQuery,
    success: ok('Stats'),
    errors: [400, 404],
  },
  {
    method: 'get',
    path: `${A}/mobilisations/{id}/stats.csv`,
    tag: 'Stats',
    summary: 'Raw events as CSV (no personal data; audit-logged)',
    auth: admin('stats.read'),
    success: csv('Streamed CSV'),
    errors: [404],
  },

  // ───────────── Media ─────────────
  {
    method: 'post',
    path: `${A}/uploads`,
    tag: 'Media',
    summary: 'Signed parameters for a direct upload to Cloudinary',
    auth: admin('upload.write'),
    success: ok('Upload parameters'),
  },
  {
    method: 'post',
    path: `${A}/uploads/complete`,
    tag: 'Media',
    summary: 'Register an uploaded image (checked, renditions made)',
    auth: admin('upload.write'),
    body: completeUploadBody,
    success: created('Asset'),
    errors: [400, 422],
  },
  {
    method: 'get',
    path: `${A}/assets/{id}`,
    tag: 'Media',
    summary: 'One asset with its renditions',
    auth: admin('admin.read'),
    success: ok('Asset'),
    errors: [404],
  },
  {
    method: 'delete',
    path: `${A}/assets/{id}`,
    tag: 'Media',
    summary: 'Delete an unused asset',
    auth: admin('upload.write'),
    success: none('Deleted'),
    errors: [404, 409],
  },

  // ───────────── Platforms and settings ─────────────
  {
    method: 'get',
    path: `${A}/platforms`,
    tag: 'Platforms and settings',
    summary: 'All platforms, including disabled',
    auth: admin('platforms.manage'),
    success: ok('Platforms'),
  },
  {
    method: 'post',
    path: `${A}/platforms`,
    tag: 'Platforms and settings',
    summary: 'Add a platform',
    auth: admin('platforms.manage'),
    body: createPlatformBody,
    success: created('Platform'),
    errors: [400, 409],
  },
  {
    method: 'patch',
    path: `${A}/platforms/{key}`,
    tag: 'Platforms and settings',
    summary: 'Edit a platform (order, methods, enabled)',
    auth: admin('platforms.manage'),
    body: updatePlatformBody,
    success: ok('Platform'),
    errors: [400, 404],
  },
  {
    method: 'get',
    path: `${A}/settings`,
    tag: 'Platforms and settings',
    summary: 'Site settings',
    auth: admin('settings.manage'),
    success: ok('Settings'),
  },
  {
    method: 'patch',
    path: `${A}/settings`,
    tag: 'Platforms and settings',
    summary: 'Change site settings',
    auth: admin('settings.manage'),
    body: updateSettingsBody,
    success: ok('Settings'),
    errors: [400],
  },

  // ───────────── Admin users ─────────────
  {
    method: 'get',
    path: `${A}/users`,
    tag: 'Admin users',
    summary: 'Admins with roles, status, 2FA and last sign-in',
    auth: admin('users.manage'),
    query: usersQuery,
    success: ok('Page of admins'),
  },
  {
    method: 'post',
    path: `${A}/users/invite`,
    tag: 'Admin users',
    summary: 'Invite an admin by email (72-hour single-use link)',
    auth: admin('users.manage'),
    body: inviteBody,
    success: created('Invited admin and emailSent'),
    errors: [400, 409],
  },
  {
    method: 'post',
    path: `${A}/users/invite/{id}/resend`,
    tag: 'Admin users',
    summary: 'New invitation link (old one stops working)',
    auth: admin('users.manage'),
    success: ok('Invited admin'),
    errors: [404, 409, 502],
  },
  {
    method: 'delete',
    path: `${A}/users/invite/{id}`,
    tag: 'Admin users',
    summary: 'Withdraw a pending invitation',
    auth: admin('users.manage'),
    success: none('Withdrawn'),
    errors: [404, 409],
  },
  {
    method: 'patch',
    path: `${A}/users/{id}/roles`,
    tag: 'Admin users',
    summary: "Replace an admin's roles (not your own; last super admin kept)",
    auth: admin('users.manage'),
    body: rolesBody,
    success: ok('Admin'),
    errors: [400, 404, 409],
  },
  {
    method: 'post',
    path: `${A}/users/{id}/deactivate`,
    tag: 'Admin users',
    summary: 'Deactivate; signs out everywhere at once',
    auth: admin('users.manage'),
    success: ok('Admin'),
    errors: [404, 409],
  },
  {
    method: 'post',
    path: `${A}/users/{id}/reactivate`,
    tag: 'Admin users',
    summary: 'Reactivate',
    auth: admin('users.manage'),
    success: ok('Admin'),
    errors: [404, 409],
  },
  {
    method: 'post',
    path: `${A}/users/{id}/unlock`,
    tag: 'Admin users',
    summary: 'Lift a sign-in lockout early',
    auth: admin('users.manage'),
    success: none('Unlocked'),
    errors: [404],
  },

  // ───────────── Internal (QStash) ─────────────
  {
    method: 'post',
    path: '/api/v1/internal/jobs/go-live',
    tag: 'Internal jobs',
    summary: 'Scheduled go-live (QStash; idempotent)',
    auth: { kind: 'qstash' },
    body: goLiveJobBody,
    success: ok('Result'),
  },
  {
    method: 'post',
    path: '/api/v1/internal/jobs/end',
    tag: 'Internal jobs',
    summary: 'Scheduled end (QStash; idempotent)',
    auth: { kind: 'qstash' },
    body: endJobBody,
    success: ok('Result'),
  },
  {
    method: 'post',
    path: '/api/v1/internal/jobs/reconcile',
    tag: 'Internal jobs',
    summary: 'Every 5 minutes: fix statuses, re-create jobs, flush leftover events',
    auth: { kind: 'qstash' },
    success: ok('Result'),
  },
];

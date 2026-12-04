/**
 * Mobilisation endpoints end to end: real route handlers, role checks, state machine and Neon
 * database. Faked: the session (src/lib/testing/guard.ts), the settings (so "approval off" never
 * touches the shared database) and the Module 6 hooks (spied). Skipped without DATABASE_URL.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';
import type { AdminRole } from '@/generated/prisma/enums';

const actor = vi.hoisted(() => ({ adminId: '', roles: ['editor'] as AdminRole[] }));
const settings = vi.hoisted(() => ({ approvalRequired: true }));
const hooks = vi.hoisted(() => ({ scheduled: [] as string[], unscheduled: [] as string[] }));

vi.mock('@/lib/auth/guard', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/auth/guard')>();
  const { testGuardDeps } = await import('@/lib/testing/guard');
  return {
    ...actual,
    requireAdmin: (req: Request, opts?: Parameters<typeof actual.requireAdmin>[1]) =>
      actual.requireAdmin(req, opts, testGuardDeps(actor)),
  };
});
vi.mock('@/server/settings/service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/server/settings/service')>();
  return {
    ...actual,
    getSettings: async () => ({ ...actual.SETTING_DEFAULTS, ...settings }),
  };
});
vi.mock('@/server/scheduling/hooks', () => ({
  onScheduled: async (m: { id: string }) => void hooks.scheduled.push(m.id),
  onUnscheduled: async (m: { id: string }) => void hooks.unscheduled.push(m.id),
  onPublicChange: () => undefined,
}));

const enabled = Boolean(process.env.DATABASE_URL?.trim());
const suffix = randomUUID().slice(0, 8);
// Far-future times, unique per run, so other scheduled content never overlaps by accident.
const base = Date.UTC(2099, 0, 1) + parseInt(suffix, 16) * 60_000;
const at = (minutes: number) => new Date(base + minutes * 60_000).toISOString();

type Json = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
type Params = { id?: string; variantId?: string };
type Handler = (req: Request, ctx: { params: Promise<any> }) => Promise<Response>; // eslint-disable-line @typescript-eslint/no-explicit-any

async function call(
  handler: Handler,
  opts: { method?: string; path?: string; body?: unknown } & Params = {},
) {
  const req = new Request(`http://localhost:3000/api/v1/admin/mobilisations${opts.path ?? ''}`, {
    method: opts.method ?? 'GET',
    headers: { 'content-type': 'application/json' },
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const res = await handler(req, {
    params: Promise.resolve({ id: opts.id ?? '', variantId: opts.variantId ?? '' }),
  });
  const text = await res.text();
  return { status: res.status, body: (text ? JSON.parse(text) : null) as Json };
}

describe.skipIf(!enabled)('mobilisation endpoints (Neon)', { timeout: 180_000 }, () => {
  let db: PrismaClient;
  let assetId: string;
  let r: {
    list: typeof import('@/app/api/v1/admin/mobilisations/route');
    item: typeof import('@/app/api/v1/admin/mobilisations/[id]/route');
    variants: typeof import('@/app/api/v1/admin/mobilisations/[id]/variants/route');
    variant: typeof import('@/app/api/v1/admin/mobilisations/[id]/variants/[variantId]/route');
    media: typeof import('@/app/api/v1/admin/mobilisations/[id]/variants/[variantId]/media/route');
    submit: typeof import('@/app/api/v1/admin/mobilisations/[id]/submit/route');
    approve: typeof import('@/app/api/v1/admin/mobilisations/[id]/approve/route');
    ret: typeof import('@/app/api/v1/admin/mobilisations/[id]/return/route');
    duplicate: typeof import('@/app/api/v1/admin/mobilisations/[id]/duplicate/route');
    comments: typeof import('@/app/api/v1/admin/mobilisations/[id]/comments/route');
    preview: typeof import('@/app/api/v1/admin/mobilisations/[id]/preview/route');
  };
  const as = (...roles: AdminRole[]) => {
    actor.roles = roles;
  };
  const post = (h: Handler, id: string, body?: unknown) =>
    call(h, { method: 'POST', id, body: body ?? {} });
  const patch = (id: string, body: unknown) => call(r.item.PATCH, { method: 'PATCH', id, body });

  /** A draft that is ready to submit: time set, default variant complete with an image. */
  async function readyDraft(title: string, start: number, end: number | null, locale = 'en') {
    as('editor');
    const created = await call(r.list.POST, {
      method: 'POST',
      body: {
        title: `${title} ${suffix}`,
        goLiveAt: at(start),
        endsAt: end === null ? null : at(end),
        variant: { locale, caption: 'Jesus is Lord', altText: 'A rooftop at dawn' },
      },
    });
    expect(created.status).toBe(201);
    const m = created.body;
    const media = await call(r.media.PUT, {
      method: 'PUT',
      id: m.id,
      variantId: m.variants[0].id,
      body: { items: [{ type: 'image', assetId }] },
    });
    expect(media.status).toBe(200);
    return media.body;
  }
  async function schedule(id: string) {
    as('editor');
    expect((await post(r.submit.POST, id)).body.status).toBe('in_review');
    as('approver');
    return post(r.approve.POST, id);
  }

  beforeAll(async () => {
    db = (await import('@/lib/db')).getDb();
    r = {
      list: await import('@/app/api/v1/admin/mobilisations/route'),
      item: await import('@/app/api/v1/admin/mobilisations/[id]/route'),
      variants: await import('@/app/api/v1/admin/mobilisations/[id]/variants/route'),
      variant: await import('@/app/api/v1/admin/mobilisations/[id]/variants/[variantId]/route'),
      media: await import('@/app/api/v1/admin/mobilisations/[id]/variants/[variantId]/media/route'),
      submit: await import('@/app/api/v1/admin/mobilisations/[id]/submit/route'),
      approve: await import('@/app/api/v1/admin/mobilisations/[id]/approve/route'),
      ret: await import('@/app/api/v1/admin/mobilisations/[id]/return/route'),
      duplicate: await import('@/app/api/v1/admin/mobilisations/[id]/duplicate/route'),
      comments: await import('@/app/api/v1/admin/mobilisations/[id]/comments/route'),
      preview: await import('@/app/api/v1/admin/mobilisations/[id]/preview/route'),
    };
    const admin = await db.admin.create({
      data: { email: `test-mob-${suffix}@example.org`, name: 'Mobilisation tester' },
    });
    actor.adminId = admin.id;
    const rendition = (w: number, h: number) => ({
      url: `https://res.cloudinary.com/demo/image/upload/x/rooftop/development/${suffix}`,
      format: 'jpg',
      width: w,
      height: h,
      provider: 'cloudinary',
    });
    const asset = await db.asset.create({
      data: {
        originalKey: `rooftop/development/test-${suffix}`,
        mimeType: 'image/jpeg',
        width: 2000,
        height: 2500,
        bytes: 1_000_000,
        createdById: admin.id,
        renditions: {
          display: rendition(1080, 1350),
          display_small: rendition(640, 800),
          share: rendition(1080, 1350),
          og: rendition(1200, 630),
        },
      },
    });
    assetId = asset.id;
  }, 180_000);

  beforeEach(() => {
    as('editor');
    settings.approvalRequired = true;
  });

  afterAll(async () => {
    if (!db || !actor.adminId) return;
    await db.mobilisation.deleteMany({ where: { slug: { contains: suffix } } });
    await db.asset.deleteMany({ where: { createdById: actor.adminId } });
    await db.auditLog.deleteMany({ where: { adminId: actor.adminId } });
    await db.admin.delete({ where: { id: actor.adminId } });
  }, 180_000);

  it('create: a draft with its default "en" variant, audit-logged; analysts cannot create', async () => {
    const res = await call(r.list.POST, { method: 'POST', body: { title: `Easter ${suffix}` } });
    expect(res.status).toBe(201);
    expect(res.body).toMatchObject({
      slug: `easter-${suffix}`,
      status: 'draft',
      shareCount: 0,
      createdBy: { id: actor.adminId },
      variants: [{ locale: 'en', regionCode: null, isDefault: true, caption: '', media: [] }],
      actions: { edit: true, submit: true, approve: false, delete: false },
    });
    expect(
      await db.auditLog.count({ where: { entityId: res.body.id, action: 'mobilisation.create' } }),
    ).toBe(1);

    as('analyst');
    expect((await call(r.list.POST, { method: 'POST', body: { title: 'Nope' } })).status).toBe(403);
    expect((await call(r.item.GET, { id: res.body.id })).status).toBe(200);
  });

  it('submit lists everything missing (422 NOT_READY)', async () => {
    const m = (await call(r.list.POST, { method: 'POST', body: { title: `Empty ${suffix}` } }))
      .body;
    const res = await post(r.submit.POST, m.id);
    expect(res.status).toBe(422);
    expect(res.body.error.details.problems.map((p: Json) => p.code)).toEqual([
      'GO_LIVE_REQUIRED',
      'CAPTION_REQUIRED',
      'ALT_TEXT_REQUIRED',
      'IMAGE_REQUIRED',
    ]);
  });

  it('draft → in_review → scheduled (approver only), with approver recorded and hook called', async () => {
    const m = await readyDraft('Christmas', 0, 60);
    expect((await post(r.submit.POST, m.id)).body.status).toBe('in_review');

    expect((await post(r.approve.POST, m.id)).status).toBe(403); // editor
    as('approver');
    const approved = await post(r.approve.POST, m.id);
    expect(approved.status).toBe(200);
    expect(approved.body).toMatchObject({ status: 'scheduled', approvedBy: { id: actor.adminId } });
    expect(hooks.scheduled).toContain(m.id);

    // Approving again is not a valid transition.
    expect((await post(r.approve.POST, m.id)).body.error.code).toBe('INVALID_TRANSITION');
  });

  it('editing a scheduled one sends it back to review and cancels its schedule', async () => {
    const m = await readyDraft('Edit after approval', 120, 180);
    await schedule(m.id);
    as('editor');
    const edited = await patch(m.id, { title: `Edited ${suffix}` });
    expect(edited.body).toMatchObject({ status: 'in_review', approvedBy: null, approvedAt: null });
    expect(hooks.unscheduled).toContain(m.id);
    expect(
      await db.auditLog.count({ where: { entityId: m.id, action: 'mobilisation.back_to_review' } }),
    ).toBe(1);

    // A PATCH that changes nothing doesn't count as an edit.
    const before = await db.auditLog.count({ where: { entityId: m.id } });
    expect((await patch(m.id, { title: `Edited ${suffix}` })).status).toBe(200);
    expect(await db.auditLog.count({ where: { entityId: m.id } })).toBe(before);
  });

  it('return needs a comment; goes back to draft; the comment is listed', async () => {
    const m = await readyDraft('Return me', 240, 300);
    await post(r.submit.POST, m.id);
    as('approver');
    expect((await post(r.ret.POST, m.id, { comment: '  ' })).status).toBe(400);
    const res = await post(r.ret.POST, m.id, { comment: 'Shorter caption please' });
    expect(res.body).toMatchObject({ status: 'draft', commentCount: 1 });

    const comments = await call(r.comments.GET, { id: m.id });
    expect(comments.body.items).toEqual([
      expect.objectContaining({
        body: 'Shorter caption please',
        admin: expect.objectContaining({ id: actor.adminId }),
      }),
    ]);
  });

  it('overlap: 409 for the same locale at an overlapping time, with the other one in details', async () => {
    const a = await readyDraft('Overlap A', 400, 460);
    await schedule(a.id);

    const b = await readyDraft('Overlap B', 430, 500);
    const res = await schedule(b.id);
    expect(res.status).toBe(409);
    expect(res.body.error).toMatchObject({
      code: 'MOBILISATION_OVERLAP',
      details: { locale: 'en', regionCode: null, conflictingMobilisation: { id: a.id } },
    });

    // A different language at the same time is fine; so is the same one right after A ends.
    const fr = await readyDraft('Overlap FR', 430, 500, 'fr');
    expect((await schedule(fr.id)).body.status).toBe('scheduled');
    const after = await readyDraft('Overlap after', 460, null);
    expect((await schedule(after.id)).body.status).toBe('scheduled');
    // An open-ended one never blocks a later start.
    const later = await readyDraft('Overlap later', 520, 530);
    expect((await schedule(later.id)).body.status).toBe('scheduled');
  });

  it('approval off: submit goes straight to scheduled; edits keep it scheduled', async () => {
    settings.approvalRequired = false;
    const m = await readyDraft('No approval', 700, 760);
    const res = await post(r.submit.POST, m.id);
    expect(res.body).toMatchObject({ status: 'scheduled', approvedBy: null });
    expect(res.body.approvedAt).not.toBeNull();

    const edited = await patch(m.id, { endsAt: at(770) });
    expect(edited.body.status).toBe('scheduled');
    expect(hooks.scheduled.filter((id) => id === m.id)).toHaveLength(2); // submit + reschedule
  });

  it('live: editors 403, approvers can edit (not the go-live time); ended is read-only', async () => {
    const m = await readyDraft('Live one', 900, 960);
    await schedule(m.id);
    await db.mobilisation.update({ where: { id: m.id }, data: { status: 'live' } }); // Module 6's job

    as('editor');
    const denied = await patch(m.id, { title: `Live edit ${suffix}` });
    expect(denied.status).toBe(403);
    expect(denied.body.error.message).toBe('Only approvers can edit a live mobilisation.');

    as('approver');
    const ok = await patch(m.id, { title: `Live edit ${suffix}`, endsAt: at(990) });
    expect(ok.body).toMatchObject({ status: 'live', title: `Live edit ${suffix}` });
    expect((await patch(m.id, { goLiveAt: at(905) })).body.error.code).toBe('LIVE_GO_LIVE_LOCKED');

    await db.mobilisation.update({ where: { id: m.id }, data: { status: 'ended' } });
    expect((await patch(m.id, { title: `Too late ${suffix}` })).body.error.code).toBe(
      'INVALID_TRANSITION',
    );
  });

  it('duplicate: a new draft with the same variants and images, no times', async () => {
    const m = await readyDraft('Original', 1000, 1060);
    as('editor');
    const copy = await post(r.duplicate.POST, m.id);
    expect(copy.status).toBe(201);
    expect(copy.body).toMatchObject({
      status: 'draft',
      title: `Original ${suffix} (copy)`,
      slug: `original-${suffix}-copy`,
      goLiveAt: null,
      endsAt: null,
      variants: [{ locale: 'en', isDefault: true, caption: 'Jesus is Lord', media: [{ assetId }] }],
    });
  });

  it('delete: super admin, drafts only', async () => {
    const draft = (await call(r.list.POST, { method: 'POST', body: { title: `Bin ${suffix}` } }))
      .body;
    expect((await call(r.item.DELETE, { method: 'DELETE', id: draft.id })).status).toBe(403);

    as('super_admin');
    expect((await call(r.item.DELETE, { method: 'DELETE', id: draft.id })).status).toBe(204);
    expect((await call(r.item.GET, { id: draft.id })).status).toBe(404);

    const m = await readyDraft('Keep', 1100, 1160);
    await schedule(m.id);
    as('super_admin');
    expect((await call(r.item.DELETE, { method: 'DELETE', id: m.id })).body.error.code).toBe(
      'INVALID_TRANSITION',
    );
  });

  it('variants: add, no duplicates, switch default, keep one default, known regions only', async () => {
    const m = await readyDraft('Variants', 1200, 1260);
    const add = (body: Json) => call(r.variants.POST, { method: 'POST', id: m.id, body });

    const withFr = await add({ locale: 'FR', regionCode: 'ng', caption: 'Jésus est Seigneur' });
    expect(withFr.status).toBe(201);
    const fr = withFr.body.variants.find((v: Json) => v.locale === 'fr');
    expect(fr).toMatchObject({ regionCode: 'NG', isDefault: false });

    expect((await add({ locale: 'fr', regionCode: 'NG' })).body.error.code).toBe('VARIANT_EXISTS');
    expect((await add({ locale: 'fr', regionCode: 'ZZ' })).body.error.code).toBe('UNKNOWN_REGION');

    const switched = await call(r.variant.PATCH, {
      method: 'PATCH',
      id: m.id,
      variantId: fr.id,
      body: { isDefault: true },
    });
    expect(switched.body.variants.filter((v: Json) => v.isDefault).map((v: Json) => v.id)).toEqual([
      fr.id,
    ]);

    const del = await call(r.variant.DELETE, { method: 'DELETE', id: m.id, variantId: fr.id });
    expect(del.body.error.code).toBe('CANNOT_DELETE_DEFAULT_VARIANT');

    // The incomplete fr variant (no alt text, no image) now blocks submit.
    const submit = await post(r.submit.POST, m.id);
    expect(submit.body.error.details.problems.map((p: Json) => p.variantId)).toEqual([
      fr.id,
      fr.id,
    ]);
  });

  it('preview: exactly the public JSON, for the variant a visitor would get', async () => {
    const m = await readyDraft('Preview', 1300, null);
    await call(r.variants.POST, {
      method: 'POST',
      id: m.id,
      body: { locale: 'fr', caption: 'Jésus est Seigneur', altText: 'Un toit' },
    });
    const res = await call(r.preview.GET, { id: m.id, path: '?locale=fr&region=CI' });
    expect(res.status).toBe(200);
    expect(Object.keys(res.body)).toEqual(['state', 'serverTime', 'mobilisation', 'campaign']);
    expect(res.body).toMatchObject({
      state: 'live',
      campaign: null,
      mobilisation: { slug: m.slug, locale: 'fr', caption: 'Jésus est Seigneur', media: [] },
    });
    const en = await call(r.preview.GET, { id: m.id, path: `?variantId=${m.variants[0].id}` });
    expect(en.body.mobilisation.media[0].renditions.og).toEqual({
      url: expect.stringContaining('res.cloudinary.com'),
      width: 1200,
      height: 630,
    });
    expect(JSON.stringify(en.body)).not.toContain(m.id);
  });

  it('list: filters by status and search; share count placeholder', async () => {
    const res = await call(r.list.GET, { path: `?search=${suffix}&status=scheduled,live` });
    expect(res.status).toBe(200);
    expect(res.body.items.length).toBeGreaterThan(0);
    for (const item of res.body.items) {
      expect(['scheduled', 'live']).toContain(item.status);
      expect(item.shareCount).toBe(0);
    }
    const page = await call(r.list.GET, { path: `?search=${suffix}&limit=2` });
    expect(page.body.items).toHaveLength(2);
    expect(page.body.nextCursor).toBeTruthy();
  });
});

import { Prisma } from '@/generated/prisma/client';
import { getDb } from '@/lib/db';
import { businessRule, conflict, notFound, validation } from '@/lib/errors';
import { toPage, type Page } from '@/lib/pagination';
import { auditDiff } from '@/server/audit/diff';
import { recordAudit } from '@/server/audit/service';
import { revalidateCampaign } from '@/server/public/purge';
import { campaignRepo, type CampaignRow } from './repo';
import {
  crossFieldIssues,
  type CreateCampaignInput,
  type ListCampaignsQuery,
  type UpdateCampaignInput,
} from './schemas';
import { nextPreviousSlugs, pickAvailableSlug, slugify } from './slug';

/** Who is acting, for the audit log. */
export type Actor = { id: string; ip: string | null };

export type CampaignDto = {
  id: string;
  slug: string;
  previousSlugs: string[];
  name: string;
  description: string | null;
  eventStartsAt: string | null;
  eventEndsAt: string | null;
  defaultCtaLabel: string | null;
  defaultCtaUrl: string | null;
  defaultHashtags: string[];
  status: 'active' | 'archived';
  archivedAt: string | null;
  mobilisationCount: number;
  createdAt: string;
  updatedAt: string;
};

const iso = (d: Date | null) => (d ? d.toISOString() : null);

export function toCampaignDto(c: CampaignRow): CampaignDto {
  return {
    id: c.id,
    slug: c.slug,
    previousSlugs: c.previousSlugs,
    name: c.name,
    description: c.description,
    eventStartsAt: iso(c.eventStartsAt),
    eventEndsAt: iso(c.eventEndsAt),
    defaultCtaLabel: c.defaultCtaLabel,
    defaultCtaUrl: c.defaultCtaUrl,
    defaultHashtags: c.defaultHashtags,
    status: c.status,
    archivedAt: iso(c.archivedAt),
    mobilisationCount: c._count.mobilisations,
    createdAt: c.createdAt.toISOString(),
    updatedAt: c.updatedAt.toISOString(),
  };
}

/** Audit snapshot: the stored fields, without the computed count. */
function snapshot(c: CampaignRow) {
  const { _count, ...fields } = c;
  void _count;
  return fields;
}

const slugTaken = (slug: string) =>
  conflict('SLUG_TAKEN', `The slug "${slug}" is already used by another campaign.`, {
    field: 'slug',
    slug,
  });

function assertCrossFieldRules(fields: Parameters<typeof crossFieldIssues>[0]) {
  const issues = crossFieldIssues(fields);
  if (issues.length) throw validation('The request is not valid.', issues);
}

/** A slug collision can still slip in between our check and the insert: report it the same way. */
function rethrowUniqueSlug(error: unknown, slug: string): never {
  if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
    throw slugTaken(slug);
  }
  throw error;
}

export async function listCampaigns(query: ListCampaignsQuery): Promise<Page<CampaignDto>> {
  const rows = await campaignRepo.list(query);
  const page = toPage(rows, query.limit);
  return { items: page.items.map(toCampaignDto), nextCursor: page.nextCursor };
}

export async function getCampaign(id: string): Promise<CampaignDto> {
  const c = await campaignRepo.findById(id);
  if (!c) throw notFound('Campaign');
  return toCampaignDto(c);
}

export async function createCampaign(input: CreateCampaignInput, actor: Actor) {
  const fields = {
    eventStartsAt: input.eventStartsAt ?? null,
    eventEndsAt: input.eventEndsAt ?? null,
    defaultCtaLabel: input.defaultCtaLabel ?? null,
    defaultCtaUrl: input.defaultCtaUrl ?? null,
  };
  assertCrossFieldRules(fields);

  let slug: string;
  if (input.slug) {
    if (await campaignRepo.isSlugTaken(input.slug)) throw slugTaken(input.slug);
    slug = input.slug;
  } else {
    slug = await pickAvailableSlug(slugify(input.name), (s) => campaignRepo.isSlugTaken(s));
  }

  try {
    const created = await getDb().$transaction(async (tx) => {
      const c = await campaignRepo.create(
        {
          ...fields,
          slug,
          name: input.name,
          description: input.description ?? null,
          defaultHashtags: input.defaultHashtags ?? [],
        },
        tx,
      );
      await recordAudit(
        {
          adminId: actor.id,
          action: 'campaign.create',
          entityType: 'campaign',
          entityId: c.id,
          before: null,
          after: snapshot(c),
          ip: actor.ip,
        },
        tx,
      );
      return c;
    });
    return toCampaignDto(created);
  } catch (error) {
    rethrowUniqueSlug(error, slug);
  }
}

export async function updateCampaign(id: string, input: UpdateCampaignInput, actor: Actor) {
  const current = await campaignRepo.findById(id);
  if (!current) throw notFound('Campaign');

  assertCrossFieldRules({
    eventStartsAt: input.eventStartsAt !== undefined ? input.eventStartsAt : current.eventStartsAt,
    eventEndsAt: input.eventEndsAt !== undefined ? input.eventEndsAt : current.eventEndsAt,
    defaultCtaLabel:
      input.defaultCtaLabel !== undefined ? input.defaultCtaLabel : current.defaultCtaLabel,
    defaultCtaUrl: input.defaultCtaUrl !== undefined ? input.defaultCtaUrl : current.defaultCtaUrl,
  });

  const data: Prisma.CampaignUpdateInput = { ...input };
  if (input.slug && input.slug !== current.slug) {
    if (await campaignRepo.isSlugTaken(input.slug, id)) throw slugTaken(input.slug);
    // Old links keep working: the old slug becomes a redirect.
    data.previousSlugs = nextPreviousSlugs(current.previousSlugs, current.slug, input.slug);
  }

  // Nothing actually changes (e.g. the same values resent): no write, no audit entry.
  const changes = auditDiff(snapshot(current), { ...snapshot(current), ...data });
  if (Object.keys(changes.after ?? {}).length === 0) return toCampaignDto(current);

  try {
    const updated = await getDb().$transaction(async (tx) => {
      const c = await campaignRepo.update(id, data, tx);
      const audit = { before: snapshot(current), after: snapshot(c) };
      await recordAudit(
        {
          adminId: actor.id,
          action: 'campaign.update',
          entityType: 'campaign',
          entityId: id,
          ...audit,
          ip: actor.ip,
        },
        tx,
      );
      return c;
    });
    await revalidateCampaign(updated, current);
    return toCampaignDto(updated);
  } catch (error) {
    rethrowUniqueSlug(error, input.slug ?? current.slug);
  }
}

/** Archive or unarchive. Repeating the same action is harmless: no change, no audit entry. */
export async function setCampaignArchived(id: string, archived: boolean, actor: Actor) {
  const current = await campaignRepo.findById(id);
  if (!current) throw notFound('Campaign');
  if ((current.status === 'archived') === archived) return toCampaignDto(current);

  const updated = await getDb().$transaction(async (tx) => {
    const c = await campaignRepo.update(
      id,
      archived
        ? { status: 'archived', archivedAt: new Date() }
        : { status: 'active', archivedAt: null },
      tx,
    );
    await recordAudit(
      {
        adminId: actor.id,
        action: archived ? 'campaign.archive' : 'campaign.unarchive',
        entityType: 'campaign',
        entityId: id,
        before: snapshot(current),
        after: snapshot(c),
        ip: actor.ip,
      },
      tx,
    );
    return c;
  });
  return toCampaignDto(updated);
}

/**
 * Rule: archived campaigns can't receive new mobilisations (their past ones stay public).
 * Module 5 calls this when a mobilisation is created or moved into a campaign.
 */
export async function assertCampaignAcceptsMobilisations(
  campaignId: string,
  db: Prisma.TransactionClient = getDb(),
) {
  const c = await db.campaign.findUnique({ where: { id: campaignId }, select: { status: true } });
  if (!c) throw notFound('Campaign');
  if (c.status === 'archived') {
    throw businessRule(
      'CAMPAIGN_ARCHIVED',
      'This campaign is archived and cannot receive new mobilisations. Unarchive it first.',
    );
  }
}

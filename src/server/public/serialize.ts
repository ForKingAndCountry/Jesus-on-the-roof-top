import { resolveCta, resolveHashtags, type Cta } from '@/server/campaigns/cta';
import { getDeliveryUrl, parseRenditions, RENDITION_KEYS } from '@/server/media/renditions';

/**
 * The public JSON shape (Module 7's /current and slug endpoints; Module 5's admin preview).
 *
 * Strict output: every field is copied by name from a whitelist. Nothing else (admin ids,
 * comments, statuses, job ids, other variants, asset keys) can leave through here.
 *
 * Product rule 4: before go-live only { title, slug, goLiveAt } are exposed — use
 * serializeUpcoming() for that; serializeMobilisation() is only for live or past content.
 */

export type PublicState = 'live' | 'upcoming' | 'past' | 'none';

export type PublicRendition = { url: string; width: number; height: number };

export type PublicMedia = {
  type: string;
  renditions: Partial<Record<(typeof RENDITION_KEYS)[number], PublicRendition>>;
};

export type PublicMobilisation = {
  title: string;
  slug: string;
  goLiveAt: string;
  endsAt: string | null;
  locale: string;
  regionCode: string | null;
  caption: string;
  hashtags: string[];
  cta: Cta | null;
  altText: string;
  media: PublicMedia[];
  shareWindow: { endsAt: string };
};

export type PublicUpcoming = { title: string; slug: string; goLiveAt: string };
export type PublicCampaign = { name: string; slug: string };

export type PublicResponse = {
  state: PublicState;
  serverTime: string;
  mobilisation?: PublicMobilisation | PublicUpcoming;
  campaign?: PublicCampaign | null;
  next?: PublicUpcoming | null;
};

// ───────────────────────────── inputs ─────────────────────────────

export type SerializableCampaign = {
  name: string;
  slug: string;
  defaultCtaLabel: string | null;
  defaultCtaUrl: string | null;
  defaultHashtags: string[];
};

export type SerializableMobilisation = {
  title: string;
  slug: string;
  goLiveAt: Date | null;
  endsAt: Date | null;
  shareWindowMinutes: number | null;
  campaign: SerializableCampaign | null;
};

export type SerializableVariant = {
  locale: string;
  regionCode: string | null;
  caption: string;
  hashtags: string[];
  ctaLabel: string | null;
  ctaUrl: string | null;
  altText: string | null;
  mediaItems: readonly { type: string; position: number; asset: { renditions: unknown } }[];
};

export type SerializeOptions = {
  /** MEDIA_DELIVERY. */
  delivery: 'cloudinary' | 'r2';
  /** settings.shareWindowMinutes, used when the mobilisation has none. */
  defaultShareWindowMinutes: number;
  /** settings.captionFooter, appended after a blank line when set. */
  captionFooter: string;
};

// ───────────────────────────── serializers ─────────────────────────────

const MINUTE = 60_000;

export function serializeMedia(
  items: SerializableVariant['mediaItems'],
  delivery: SerializeOptions['delivery'],
): PublicMedia[] {
  return [...items]
    .sort((a, b) => a.position - b.position)
    .map((item) => {
      const stored = parseRenditions(item.asset.renditions);
      const renditions: PublicMedia['renditions'] = {};
      for (const name of RENDITION_KEYS) {
        const r = stored[name];
        const url = getDeliveryUrl(stored, name, delivery);
        if (r && url) renditions[name] = { url, width: r.width, height: r.height };
      }
      return { type: item.type, renditions };
    });
}

/** Full content. Only for a mobilisation that is live or past (or an admin preview). */
export function serializeMobilisation(
  m: SerializableMobilisation,
  v: SerializableVariant,
  opts: SerializeOptions,
): PublicMobilisation {
  if (!m.goLiveAt) throw new Error('serializeMobilisation needs a go-live time.');
  const windowMinutes = m.shareWindowMinutes ?? opts.defaultShareWindowMinutes;
  const windowEnd = new Date(m.goLiveAt.getTime() + windowMinutes * MINUTE);
  const shareWindowEnd = m.endsAt && m.endsAt < windowEnd ? m.endsAt : windowEnd;
  const footer = opts.captionFooter.trim();

  return {
    title: m.title,
    slug: m.slug,
    goLiveAt: m.goLiveAt.toISOString(),
    endsAt: m.endsAt?.toISOString() ?? null,
    locale: v.locale,
    regionCode: v.regionCode,
    caption: footer ? `${v.caption}\n\n${footer}` : v.caption,
    hashtags: resolveHashtags(v, m.campaign),
    cta: resolveCta(v, m.campaign),
    altText: v.altText ?? '',
    media: serializeMedia(v.mediaItems, opts.delivery),
    shareWindow: { endsAt: shareWindowEnd.toISOString() },
  };
}

/** Before go-live: nothing but the title, slug and time (product rule 4). */
export function serializeUpcoming(
  m: Pick<SerializableMobilisation, 'title' | 'slug' | 'goLiveAt'>,
) {
  if (!m.goLiveAt) throw new Error('serializeUpcoming needs a go-live time.');
  return { title: m.title, slug: m.slug, goLiveAt: m.goLiveAt.toISOString() };
}

export function serializeCampaign(c: SerializableCampaign | null): PublicCampaign | null {
  return c ? { name: c.name, slug: c.slug } : null;
}

/** The whole /current-style response. */
export function buildPublicResponse(input: {
  state: PublicState;
  now: Date;
  mobilisation?: SerializableMobilisation | null;
  variant?: SerializableVariant | null;
  next?: Pick<SerializableMobilisation, 'title' | 'slug' | 'goLiveAt'> | null;
  opts: SerializeOptions;
}): PublicResponse {
  const { state, mobilisation: m, variant: v } = input;
  const response: PublicResponse = { state, serverTime: input.now.toISOString() };
  if (m && (state === 'live' || state === 'past') && v) {
    response.mobilisation = serializeMobilisation(m, v, input.opts);
    response.campaign = serializeCampaign(m.campaign);
  } else if (m && state === 'upcoming') {
    response.mobilisation = serializeUpcoming(m);
  }
  if (input.next !== undefined) response.next = input.next ? serializeUpcoming(input.next) : null;
  return response;
}

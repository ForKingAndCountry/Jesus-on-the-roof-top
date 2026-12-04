import { getEnv } from '@/lib/env';
import { visibleState } from '@/server/scheduling/isLive';
import { defaultPublicDeps, type PublicDeps, type Who } from './service';
import { revive } from './repo';
import { selectVariant } from './select-variant';
import { serializeMobilisation } from './serialize';

/**
 * Open Graph / Twitter fields for the share page's <head> (the frontend's generateMetadata).
 *
 * Same visibility rule as the API: before go-live only the title is known (no image, no
 * description), so a link previewed early by WhatsApp or Facebook reveals nothing. Hidden and
 * unknown slugs return null (the page renders its 404).
 *
 * Page paths are an assumption until the frontend exists (D61): mobilisations at /m/<slug>,
 * campaigns at /c/<slug>, on PUBLIC_SITE_URL (default APP_BASE_URL).
 */
export type ShareMeta = {
  title: string;
  description: string | null;
  canonicalUrl: string;
  /** noindex while upcoming: search engines would otherwise keep the bare countdown page. */
  robots: 'index' | 'noindex';
  image: { url: string; width: number; height: number; alt: string } | null;
  openGraph: {
    type: 'article';
    title: string;
    description: string | null;
    url: string;
    siteName: string;
    locale: string | null;
    images: { url: string; width: number; height: number; alt: string }[];
  };
  twitter: {
    card: 'summary_large_image' | 'summary';
    title: string;
    description: string | null;
    images: string[];
  };
};

export const SITE_NAME = 'Jesus on the Rooftop';
const DESCRIPTION_MAX = 200;

export const mobilisationPath = (slug: string) => `/m/${encodeURIComponent(slug)}`;
export const campaignPath = (slug: string) => `/c/${encodeURIComponent(slug)}`;

export function siteUrl(path: string): string {
  const env = getEnv();
  return new URL(path, env.PUBLIC_SITE_URL ?? env.APP_BASE_URL).toString();
}

/** First line-ish of the caption, without hashtags, cut at a word boundary. */
export function describe(caption: string): string | null {
  const text = caption
    .replace(/(^|\s)#[\p{L}\p{N}_]+/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return null;
  if (text.length <= DESCRIPTION_MAX) return text;
  const cut = text.slice(0, DESCRIPTION_MAX - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > DESCRIPTION_MAX / 2 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export async function getShareMeta(
  slug: string,
  who: Who = { locale: null, region: null },
  deps: PublicDeps = defaultPublicDeps,
): Promise<ShareMeta | null> {
  const stored = await deps.mobilisation(slug);
  if (!stored) return null;
  const m = revive(stored);
  const state = visibleState(m, deps.now());
  if (state === 'hidden') return null;
  // An old slug only resolves once the content is public (the new slug would be a spoiler).
  if (state === 'upcoming' && m.slug !== slug) return null;

  const url = siteUrl(mobilisationPath(m.slug));
  const base = (description: string | null, image: ShareMeta['image'], locale: string | null) =>
    ({
      title: m.title,
      description,
      canonicalUrl: url,
      robots: state === 'upcoming' ? 'noindex' : 'index',
      image,
      openGraph: {
        type: 'article',
        title: m.title,
        description,
        url,
        siteName: SITE_NAME,
        locale,
        images: image ? [image] : [],
      },
      twitter: {
        card: image ? 'summary_large_image' : 'summary',
        title: m.title,
        description,
        images: image ? [image.url] : [],
      },
    }) satisfies ShareMeta;

  if (state === 'upcoming') return base(null, null, null);

  const variant = selectVariant(m.variants, who.locale, who.region);
  if (!variant) return null;
  const settings = await deps.settings();
  const pub = serializeMobilisation(m, variant, {
    delivery: deps.delivery(),
    defaultShareWindowMinutes: settings.shareWindowMinutes,
    captionFooter: '', // the footer is for sharing, not for link previews
  });
  const og = pub.media[0]?.renditions.og;
  const image = og ? { url: og.url, width: og.width, height: og.height, alt: pub.altText } : null;
  return base(describe(variant.caption), image, variant.locale.replace('-', '_'));
}

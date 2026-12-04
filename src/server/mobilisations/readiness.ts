/**
 * What must be true before a mobilisation can be submitted or approved. Every variant must be
 * complete (not just the default one), so no half-finished language version can go live.
 */
export type ReadinessInput = {
  goLiveAt: Date | null;
  endsAt: Date | null;
  variants: readonly {
    id: string;
    locale: string;
    regionCode: string | null;
    isDefault: boolean;
    caption: string;
    altText: string | null;
    mediaItems: readonly { type: string }[];
  }[];
};

export type ReadinessProblem = {
  code: string;
  message: string;
  field?: string;
  variantId?: string;
};

export function checkReadiness(m: ReadinessInput, now: Date): ReadinessProblem[] {
  const problems: ReadinessProblem[] = [];

  if (!m.goLiveAt) {
    problems.push({ code: 'GO_LIVE_REQUIRED', field: 'goLiveAt', message: 'Set a go-live time.' });
  } else if (m.goLiveAt <= now) {
    problems.push({
      code: 'GO_LIVE_IN_PAST',
      field: 'goLiveAt',
      message: 'The go-live time must be in the future.',
    });
  }
  if (m.goLiveAt && m.endsAt && m.endsAt <= m.goLiveAt) {
    problems.push({
      code: 'ENDS_BEFORE_GO_LIVE',
      field: 'endsAt',
      message: 'The end time must be after the go-live time.',
    });
  }

  if (!m.variants.some((v) => v.isDefault)) {
    problems.push({ code: 'NO_DEFAULT_VARIANT', message: 'Add a default version.' });
  }
  for (const v of m.variants) {
    const name = `${v.locale}${v.regionCode ? `/${v.regionCode}` : ''}`;
    if (!v.caption.trim()) {
      problems.push({
        code: 'CAPTION_REQUIRED',
        field: 'caption',
        variantId: v.id,
        message: `Version ${name}: add a caption.`,
      });
    }
    if (!v.altText?.trim()) {
      problems.push({
        code: 'ALT_TEXT_REQUIRED',
        field: 'altText',
        variantId: v.id,
        message: `Version ${name}: add alt text (a description of the image for screen readers).`,
      });
    }
    if (!v.mediaItems.some((i) => i.type === 'image')) {
      problems.push({
        code: 'IMAGE_REQUIRED',
        field: 'media',
        variantId: v.id,
        message: `Version ${name}: add at least one image.`,
      });
    }
  }
  return problems;
}

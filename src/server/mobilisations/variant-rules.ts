import { businessRule } from '@/lib/errors';

/**
 * Rule: every mobilisation has exactly one default variant.
 *
 * Enforced twice:
 *  1. Here, in the service layer, so callers get a clear 422 error.
 *  2. In the database, by a partial unique index (see the init migration), so no code
 *     path can ever save two defaults, even under concurrent requests.
 */

export type VariantLike = { id: string; isDefault: boolean };

/** Throws 422 NO_DEFAULT_VARIANT or MULTIPLE_DEFAULT_VARIANTS when the rule is broken. */
export function assertExactlyOneDefault(variants: readonly VariantLike[]): VariantLike {
  const defaults = variants.filter((v) => v.isDefault);
  if (defaults.length === 0) {
    throw businessRule('NO_DEFAULT_VARIANT', 'A mobilisation needs exactly one default variant.');
  }
  if (defaults.length > 1) {
    throw businessRule(
      'MULTIPLE_DEFAULT_VARIANTS',
      'A mobilisation can only have one default variant.',
      { variantIds: defaults.map((v) => v.id) },
    );
  }
  return defaults[0]!;
}

/**
 * The variants after making `variantId` the default: it becomes the only default.
 * Use it to compute the change, then write it in one transaction (unset others first,
 * so the partial unique index never sees two defaults).
 */
export function withDefault<T extends VariantLike>(variants: readonly T[], variantId: string): T[] {
  if (!variants.some((v) => v.id === variantId)) {
    throw businessRule(
      'VARIANT_NOT_IN_MOBILISATION',
      'That variant does not belong to this mobilisation.',
    );
  }
  return variants.map((v) => ({ ...v, isDefault: v.id === variantId }));
}

/** Deleting the default variant would leave none. */
export function assertCanDelete(variants: readonly VariantLike[], variantId: string): void {
  const target = variants.find((v) => v.id === variantId);
  if (target?.isDefault) {
    throw businessRule(
      'CANNOT_DELETE_DEFAULT_VARIANT',
      'Make another variant the default before deleting this one.',
    );
  }
}

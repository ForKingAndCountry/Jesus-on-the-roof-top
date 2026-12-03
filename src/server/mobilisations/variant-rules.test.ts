import { describe, expect, it } from 'vitest';
import { assertCanDelete, assertExactlyOneDefault, withDefault } from './variant-rules';

const en = { id: 'v_en', isDefault: true };
const fr = { id: 'v_fr', isDefault: false };
const ng = { id: 'v_ng', isDefault: false };

describe('one default variant per mobilisation', () => {
  it('passes with exactly one default and returns it', () => {
    expect(assertExactlyOneDefault([en, fr, ng])).toBe(en);
  });

  it('fails with no default', () => {
    expect(() => assertExactlyOneDefault([fr, ng])).toThrowError(
      expect.objectContaining({ code: 'NO_DEFAULT_VARIANT', status: 422 }),
    );
    expect(() => assertExactlyOneDefault([])).toThrowError(
      expect.objectContaining({ code: 'NO_DEFAULT_VARIANT' }),
    );
  });

  it('fails with two defaults and names them', () => {
    expect(() => assertExactlyOneDefault([en, { ...fr, isDefault: true }])).toThrowError(
      expect.objectContaining({
        code: 'MULTIPLE_DEFAULT_VARIANTS',
        details: { variantIds: ['v_en', 'v_fr'] },
      }),
    );
  });

  it('switching the default leaves exactly one default', () => {
    const next = withDefault([en, fr, ng], 'v_fr');
    expect(next.filter((v) => v.isDefault).map((v) => v.id)).toEqual(['v_fr']);
    expect(() => assertExactlyOneDefault(next)).not.toThrow();
  });

  it('cannot make a variant from another mobilisation the default', () => {
    expect(() => withDefault([en, fr], 'v_other')).toThrowError(
      expect.objectContaining({ code: 'VARIANT_NOT_IN_MOBILISATION' }),
    );
  });

  it('cannot delete the default variant', () => {
    expect(() => assertCanDelete([en, fr], 'v_en')).toThrowError(
      expect.objectContaining({ code: 'CANNOT_DELETE_DEFAULT_VARIANT' }),
    );
    expect(() => assertCanDelete([en, fr], 'v_fr')).not.toThrow();
  });
});

/**
 * Database-level rules, checked against a real Neon database.
 *
 * Runs only when DATABASE_URL is set (from .env.local); skipped otherwise, e.g. in CI.
 * Point it at a Neon *development branch*, never production. Every row it creates uses a
 * random slug and is deleted afterwards.
 */
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { PrismaClient } from '@/generated/prisma/client';

const hasDb = Boolean(process.env.DATABASE_URL?.trim());
const suffix = randomUUID().slice(0, 8);
const slug = (name: string) => `test-${name}-${suffix}`;

describe.skipIf(!hasDb)('database rules (Neon)', () => {
  let db: PrismaClient;
  let mobilisationId: string;

  beforeAll(async () => {
    const { getDb } = await import('@/lib/db');
    db = getDb();
    const m = await db.mobilisation.create({
      data: {
        slug: slug('m'),
        title: 'Integration test mobilisation',
        variants: { create: { locale: 'en', isDefault: true, caption: 'Test' } },
      },
    });
    mobilisationId = m.id;
  });

  afterAll(async () => {
    if (!db) return;
    await db.mobilisation.deleteMany({
      where: { slug: { startsWith: 'test-', endsWith: suffix } },
    });
    await db.campaign.deleteMany({ where: { slug: { startsWith: 'test-', endsWith: suffix } } });
  });

  describe('one default variant per mobilisation', () => {
    it('rejects a second default variant', async () => {
      await expect(
        db.variant.create({ data: { mobilisationId, locale: 'fr', isDefault: true } }),
      ).rejects.toMatchObject({ code: 'P2002' });
    });

    it('allows any number of non-default variants', async () => {
      await db.variant.create({ data: { mobilisationId, locale: 'fr', isDefault: false } });
      await db.variant.create({ data: { mobilisationId, locale: 'pt', isDefault: false } });
      const defaults = await db.variant.count({ where: { mobilisationId, isDefault: true } });
      expect(defaults).toBe(1);
    });

    it('allows switching the default when the old one is unset first, in one transaction', async () => {
      const fr = await db.variant.findFirstOrThrow({
        where: { mobilisationId, locale: 'fr', regionCode: null },
      });
      await db.$transaction([
        db.variant.updateMany({
          where: { mobilisationId, isDefault: true },
          data: { isDefault: false },
        }),
        db.variant.update({ where: { id: fr.id }, data: { isDefault: true } }),
      ]);
      const defaults = await db.variant.findMany({ where: { mobilisationId, isDefault: true } });
      expect(defaults.map((v) => v.locale)).toEqual(['fr']);
    });
  });

  describe('variant uniqueness on (mobilisation, locale, region)', () => {
    it('rejects two global variants for the same locale (NULL region)', async () => {
      await expect(
        db.variant.create({ data: { mobilisationId, locale: 'en', regionCode: null } }),
      ).rejects.toMatchObject({ code: 'P2002' });
    });

    it('allows a regional variant beside the global one, but not two for the same region', async () => {
      await db.variant.create({ data: { mobilisationId, locale: 'en', regionCode: 'NG' } });
      await expect(
        db.variant.create({ data: { mobilisationId, locale: 'en', regionCode: 'NG' } }),
      ).rejects.toMatchObject({ code: 'P2002' });
      await db.variant.create({ data: { mobilisationId, locale: 'en', regionCode: 'GH' } });
    });
  });

  describe('slug uniqueness', () => {
    it('rejects a duplicate mobilisation slug', async () => {
      await expect(
        db.mobilisation.create({ data: { slug: slug('m'), title: 'Duplicate' } }),
      ).rejects.toMatchObject({ code: 'P2002' });
    });

    it('rejects a duplicate campaign slug', async () => {
      await db.campaign.create({ data: { slug: slug('c'), name: 'Test campaign' } });
      await expect(
        db.campaign.create({ data: { slug: slug('c'), name: 'Duplicate' } }),
      ).rejects.toMatchObject({ code: 'P2002' });
    });
  });

  it('deleting a mobilisation removes its variants (cascade)', async () => {
    const m = await db.mobilisation.create({
      data: {
        slug: slug('cascade'),
        title: 'Cascade',
        variants: { create: { locale: 'en', isDefault: true } },
      },
    });
    await db.mobilisation.delete({ where: { id: m.id } });
    expect(await db.variant.count({ where: { mobilisationId: m.id } })).toBe(0);
  });
});

/**
 * Idempotent seed: safe to run any number of times.
 *
 * It only CREATES missing rows. Rows that already exist are left as they are, so running the
 * seed again never overwrites changes the admin team made (button order, settings, etc.).
 * Regions are the exception: their names are reference data and are kept up to date.
 *
 * Run: pnpm db:seed
 */
import { hashPassword } from 'better-auth/crypto';
import { config as loadEnv } from 'dotenv';
import { Prisma } from '../src/generated/prisma/client';
import { createPrismaClient } from '../src/lib/db';
import { getEnv } from '../src/lib/env';
import {
  DEFAULT_SETTINGS,
  PLATFORMS,
  REGIONS,
  SAMPLE_CAMPAIGN,
  SAMPLE_MOBILISATION,
} from './seed-data';

// Imports are hoisted, so this runs before any database work below (nothing reads env at import).
loadEnv({ path: ['.env.local', '.env'], quiet: true });
const db = createPrismaClient(getEnv().DATABASE_URL);

/** Prisma needs JsonNull, not null, to store a JSON null value. */
const toJson = (value: unknown) =>
  value === null ? Prisma.JsonNull : (value as Prisma.InputJsonValue);

async function seedPlatforms() {
  let created = 0;
  for (const p of PLATFORMS) {
    const existing = await db.platform.findUnique({ where: { key: p.key } });
    if (existing) continue;
    await db.platform.create({
      data: {
        key: p.key,
        label: p.label,
        position: p.position,
        enabled: p.enabled,
        hintKey: p.hintKey,
        methods: p.methods as Prisma.InputJsonValue,
      },
    });
    created++;
  }
  return created;
}

async function seedSettings() {
  let created = 0;
  for (const [key, value] of Object.entries(DEFAULT_SETTINGS)) {
    const existing = await db.setting.findUnique({ where: { key } });
    if (existing) continue;
    await db.setting.create({ data: { key, value: toJson(value) } });
    created++;
  }
  return created;
}

async function seedRegions() {
  for (const r of REGIONS) {
    await db.region.upsert({
      where: { code: r.code },
      create: { code: r.code, name: r.name },
      update: { name: r.name },
    });
  }
  return REGIONS.length;
}

async function seedSampleContent() {
  const campaign = await db.campaign.upsert({
    where: { slug: SAMPLE_CAMPAIGN.slug },
    create: SAMPLE_CAMPAIGN,
    update: {},
  });

  const existing = await db.mobilisation.findUnique({ where: { slug: SAMPLE_MOBILISATION.slug } });
  if (existing) return { campaign: campaign.slug, mobilisationCreated: false };

  await db.mobilisation.create({
    data: {
      slug: SAMPLE_MOBILISATION.slug,
      title: SAMPLE_MOBILISATION.title,
      status: 'draft',
      campaignId: campaign.id,
      variants: {
        create: {
          locale: 'en',
          regionCode: null,
          isDefault: true,
          caption: SAMPLE_MOBILISATION.caption,
          altText: SAMPLE_MOBILISATION.altText,
        },
      },
    },
  });
  return { campaign: campaign.slug, mobilisationCreated: true };
}

/**
 * First super admin from SEED_ADMIN_EMAIL / SEED_ADMIN_PASSWORD. Created only if no admin with
 * that email exists. Two-factor starts OFF, so the first sign-in must set up the authenticator
 * app before anything else works. Further admins are invited from the admin (Module 11).
 */
async function seedSuperAdmin(): Promise<string> {
  const env = getEnv();
  if (!env.SEED_ADMIN_EMAIL || !env.SEED_ADMIN_PASSWORD) {
    return 'skipped (set SEED_ADMIN_EMAIL and SEED_ADMIN_PASSWORD in .env.local)';
  }
  const email = env.SEED_ADMIN_EMAIL.trim().toLowerCase();
  if (await db.admin.findUnique({ where: { email } })) return `${email} already exists`;

  const passwordHash = await hashPassword(env.SEED_ADMIN_PASSWORD);
  await db.$transaction(async (tx) => {
    const admin = await tx.admin.create({
      data: { email, name: 'Super Admin', emailVerified: true, status: 'active' },
    });
    // Better Auth's email/password account: accountId is the user id for "credential".
    await tx.adminAccount.create({
      data: {
        userId: admin.id,
        accountId: admin.id,
        providerId: 'credential',
        password: passwordHash,
      },
    });
    await tx.roleAssignment.create({
      data: { adminId: admin.id, role: 'super_admin', scopeType: 'global' },
    });
    await tx.auditLog.create({
      data: {
        adminId: null,
        action: 'admin.seed',
        entityType: 'admin',
        entityId: admin.id,
        after: { email, roles: ['super_admin'] },
      },
    });
  });
  return `${email} created (sign in, then set up two-factor)`;
}

async function main() {
  const platforms = await seedPlatforms();
  const settings = await seedSettings();
  const regions = await seedRegions();
  const sample = await seedSampleContent();
  const superAdmin = await seedSuperAdmin();

  console.log('Seed complete:');
  console.log(`  platforms created: ${platforms} (of ${PLATFORMS.length})`);
  console.log(`  settings created:  ${settings} (of ${Object.keys(DEFAULT_SETTINGS).length})`);
  console.log(`  regions upserted:  ${regions}`);
  console.log(`  campaign:          ${sample.campaign}`);
  console.log(`  sample draft:      ${sample.mobilisationCreated ? 'created' : 'already there'}`);
  console.log(`  super admin:       ${superAdmin}`);
}

main()
  .catch((error) => {
    console.error(error);
    process.exitCode = 1;
  })
  .finally(() => db.$disconnect());

-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "MobilisationStatus" AS ENUM ('draft', 'in_review', 'scheduled', 'live', 'ended', 'unpublished');

-- CreateEnum
CREATE TYPE "CampaignStatus" AS ENUM ('active', 'archived');

-- CreateEnum
CREATE TYPE "MediaType" AS ENUM ('image', 'video', 'text');

-- CreateEnum
CREATE TYPE "AdminRole" AS ENUM ('super_admin', 'editor', 'approver', 'analyst');

-- CreateEnum
CREATE TYPE "ScopeType" AS ENUM ('global', 'region', 'campaign');

-- CreateEnum
CREATE TYPE "ShareOutcome" AS ENUM ('started', 'fallback', 'failed');

-- CreateEnum
CREATE TYPE "DeviceType" AS ENUM ('phone', 'tablet', 'desktop', 'unknown');

-- CreateEnum
CREATE TYPE "VisitState" AS ENUM ('live', 'upcoming', 'past', 'none');

-- CreateEnum
CREATE TYPE "AdminStatus" AS ENUM ('invited', 'active', 'deactivated');

-- CreateTable
CREATE TABLE "campaigns" (
    "id" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "previous_slugs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "name" TEXT NOT NULL,
    "description" TEXT,
    "event_starts_at" TIMESTAMPTZ(3),
    "event_ends_at" TIMESTAMPTZ(3),
    "default_cta_label" TEXT,
    "default_cta_url" TEXT,
    "default_hashtags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "status" "CampaignStatus" NOT NULL DEFAULT 'active',
    "archived_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "campaigns_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "mobilisations" (
    "id" TEXT NOT NULL,
    "campaign_id" TEXT,
    "slug" TEXT NOT NULL,
    "previous_slugs" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "title" TEXT NOT NULL,
    "status" "MobilisationStatus" NOT NULL DEFAULT 'draft',
    "go_live_at" TIMESTAMPTZ(3),
    "ends_at" TIMESTAMPTZ(3),
    "priority" INTEGER NOT NULL DEFAULT 0,
    "share_window_minutes" INTEGER,
    "created_by_id" TEXT,
    "approved_by_id" TEXT,
    "approved_at" TIMESTAMPTZ(3),
    "published_at" TIMESTAMPTZ(3),
    "unpublished_at" TIMESTAMPTZ(3),
    "go_live_job_id" TEXT,
    "end_job_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "mobilisations_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "variants" (
    "id" TEXT NOT NULL,
    "mobilisation_id" TEXT NOT NULL,
    "locale" TEXT NOT NULL,
    "region_code" TEXT,
    "is_default" BOOLEAN NOT NULL DEFAULT false,
    "caption" TEXT NOT NULL DEFAULT '',
    "hashtags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "cta_label" TEXT,
    "cta_url" TEXT,
    "alt_text" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "variants_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "media_items" (
    "id" TEXT NOT NULL,
    "variant_id" TEXT NOT NULL,
    "type" "MediaType" NOT NULL DEFAULT 'image',
    "position" INTEGER NOT NULL,
    "asset_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "media_items_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "assets" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL DEFAULT 'cloudinary',
    "original_key" TEXT NOT NULL,
    "mime_type" TEXT NOT NULL,
    "width" INTEGER NOT NULL,
    "height" INTEGER NOT NULL,
    "bytes" INTEGER NOT NULL,
    "checksum" TEXT,
    "renditions" JSONB NOT NULL DEFAULT '{}',
    "created_by_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "assets_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "platforms" (
    "id" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "position" INTEGER NOT NULL,
    "methods" JSONB NOT NULL DEFAULT '[]',
    "hint_key" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "platforms_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "admins" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "email_verified" BOOLEAN NOT NULL DEFAULT false,
    "image" TEXT,
    "status" "AdminStatus" NOT NULL DEFAULT 'active',
    "last_login_at" TIMESTAMPTZ(3),
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "admins_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "role_assignments" (
    "id" TEXT NOT NULL,
    "admin_id" TEXT NOT NULL,
    "role" "AdminRole" NOT NULL,
    "scope_type" "ScopeType" NOT NULL DEFAULT 'global',
    "scope_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "role_assignments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "regions" (
    "id" TEXT NOT NULL,
    "code" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "parent_id" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "regions_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "approval_comments" (
    "id" TEXT NOT NULL,
    "mobilisation_id" TEXT NOT NULL,
    "admin_id" TEXT NOT NULL,
    "body" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "approval_comments_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "audit_logs" (
    "id" TEXT NOT NULL,
    "admin_id" TEXT,
    "action" TEXT NOT NULL,
    "entity_type" TEXT NOT NULL,
    "entity_id" TEXT NOT NULL,
    "before" JSONB,
    "after" JSONB,
    "ip" TEXT,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "audit_logs_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "settings" (
    "key" TEXT NOT NULL,
    "value" JSONB NOT NULL,
    "updated_by_id" TEXT,
    "updated_at" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "settings_pkey" PRIMARY KEY ("key")
);

-- CreateTable
CREATE TABLE "share_events" (
    "id" TEXT NOT NULL,
    "campaign_id" TEXT,
    "mobilisation_id" TEXT NOT NULL,
    "variant_id" TEXT,
    "platform_key" TEXT NOT NULL,
    "method" TEXT NOT NULL,
    "outcome" "ShareOutcome" NOT NULL,
    "country_code" CHAR(2),
    "device_type" "DeviceType" NOT NULL DEFAULT 'unknown',
    "os_family" TEXT,
    "anon_device_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "share_events_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "visit_events" (
    "id" TEXT NOT NULL,
    "campaign_id" TEXT,
    "mobilisation_id" TEXT,
    "variant_id" TEXT,
    "state" "VisitState" NOT NULL,
    "country_code" CHAR(2),
    "device_type" "DeviceType" NOT NULL DEFAULT 'unknown',
    "os_family" TEXT,
    "referrer" TEXT,
    "in_app_browser" BOOLEAN NOT NULL DEFAULT false,
    "anon_device_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "visit_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "campaigns_slug_key" ON "campaigns"("slug");

-- CreateIndex
CREATE INDEX "campaigns_status_idx" ON "campaigns"("status");

-- CreateIndex
CREATE UNIQUE INDEX "mobilisations_slug_key" ON "mobilisations"("slug");

-- CreateIndex
CREATE INDEX "mobilisations_status_go_live_at_idx" ON "mobilisations"("status", "go_live_at");

-- CreateIndex
CREATE INDEX "mobilisations_campaign_id_idx" ON "mobilisations"("campaign_id");

-- CreateIndex
CREATE INDEX "variants_mobilisation_id_idx" ON "variants"("mobilisation_id");

-- CreateIndex
CREATE UNIQUE INDEX "variants_mobilisation_locale_region_key" ON "variants"("mobilisation_id", "locale", "region_code") WHERE (region_code IS NOT NULL);

-- CreateIndex
CREATE UNIQUE INDEX "variants_mobilisation_locale_global_key" ON "variants"("mobilisation_id", "locale") WHERE (region_code IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "variants_one_default_per_mobilisation" ON "variants"("mobilisation_id") WHERE (is_default);

-- CreateIndex
CREATE INDEX "media_items_asset_id_idx" ON "media_items"("asset_id");

-- CreateIndex
CREATE UNIQUE INDEX "media_items_variant_id_position_key" ON "media_items"("variant_id", "position");

-- CreateIndex
CREATE UNIQUE INDEX "assets_original_key_key" ON "assets"("original_key");

-- CreateIndex
CREATE UNIQUE INDEX "platforms_key_key" ON "platforms"("key");

-- CreateIndex
CREATE INDEX "platforms_enabled_position_idx" ON "platforms"("enabled", "position");

-- CreateIndex
CREATE UNIQUE INDEX "admins_email_key" ON "admins"("email");

-- CreateIndex
CREATE INDEX "role_assignments_admin_id_idx" ON "role_assignments"("admin_id");

-- CreateIndex
CREATE UNIQUE INDEX "role_assignments_scoped_key" ON "role_assignments"("admin_id", "role", "scope_type", "scope_id") WHERE (scope_id IS NOT NULL);

-- CreateIndex
CREATE UNIQUE INDEX "role_assignments_unscoped_key" ON "role_assignments"("admin_id", "role", "scope_type") WHERE (scope_id IS NULL);

-- CreateIndex
CREATE UNIQUE INDEX "regions_code_key" ON "regions"("code");

-- CreateIndex
CREATE INDEX "approval_comments_mobilisation_id_created_at_idx" ON "approval_comments"("mobilisation_id", "created_at");

-- CreateIndex
CREATE INDEX "audit_logs_entity_type_entity_id_idx" ON "audit_logs"("entity_type", "entity_id");

-- CreateIndex
CREATE INDEX "audit_logs_admin_id_created_at_idx" ON "audit_logs"("admin_id", "created_at");

-- CreateIndex
CREATE INDEX "audit_logs_created_at_idx" ON "audit_logs"("created_at");

-- CreateIndex
CREATE INDEX "share_events_mobilisation_id_created_at_idx" ON "share_events"("mobilisation_id", "created_at");

-- CreateIndex
CREATE INDEX "share_events_campaign_id_created_at_idx" ON "share_events"("campaign_id", "created_at");

-- CreateIndex
CREATE INDEX "visit_events_mobilisation_id_created_at_idx" ON "visit_events"("mobilisation_id", "created_at");

-- CreateIndex
CREATE INDEX "visit_events_campaign_id_created_at_idx" ON "visit_events"("campaign_id", "created_at");

-- AddForeignKey
ALTER TABLE "mobilisations" ADD CONSTRAINT "mobilisations_campaign_id_fkey" FOREIGN KEY ("campaign_id") REFERENCES "campaigns"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobilisations" ADD CONSTRAINT "mobilisations_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "admins"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "mobilisations" ADD CONSTRAINT "mobilisations_approved_by_id_fkey" FOREIGN KEY ("approved_by_id") REFERENCES "admins"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "variants" ADD CONSTRAINT "variants_mobilisation_id_fkey" FOREIGN KEY ("mobilisation_id") REFERENCES "mobilisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_items" ADD CONSTRAINT "media_items_variant_id_fkey" FOREIGN KEY ("variant_id") REFERENCES "variants"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "media_items" ADD CONSTRAINT "media_items_asset_id_fkey" FOREIGN KEY ("asset_id") REFERENCES "assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "assets" ADD CONSTRAINT "assets_created_by_id_fkey" FOREIGN KEY ("created_by_id") REFERENCES "admins"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "role_assignments" ADD CONSTRAINT "role_assignments_admin_id_fkey" FOREIGN KEY ("admin_id") REFERENCES "admins"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "regions" ADD CONSTRAINT "regions_parent_id_fkey" FOREIGN KEY ("parent_id") REFERENCES "regions"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_comments" ADD CONSTRAINT "approval_comments_mobilisation_id_fkey" FOREIGN KEY ("mobilisation_id") REFERENCES "mobilisations"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "approval_comments" ADD CONSTRAINT "approval_comments_admin_id_fkey" FOREIGN KEY ("admin_id") REFERENCES "admins"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "audit_logs" ADD CONSTRAINT "audit_logs_admin_id_fkey" FOREIGN KEY ("admin_id") REFERENCES "admins"("id") ON DELETE SET NULL ON UPDATE CASCADE;

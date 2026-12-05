-- CreateEnum
CREATE TYPE "ActionType" AS ENUM ('download', 'copy_caption', 'cta_click');

-- CreateTable
CREATE TABLE "action_events" (
    "id" TEXT NOT NULL,
    "campaign_id" TEXT,
    "mobilisation_id" TEXT NOT NULL,
    "variant_id" TEXT,
    "type" "ActionType" NOT NULL,
    "platform_key" TEXT,
    "country_code" CHAR(2),
    "device_type" "DeviceType" NOT NULL DEFAULT 'unknown',
    "os_family" TEXT,
    "anon_device_id" TEXT NOT NULL,
    "created_at" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "action_events_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "action_events_mobilisation_id_created_at_idx" ON "action_events"("mobilisation_id", "created_at");

-- CreateIndex
CREATE INDEX "action_events_campaign_id_created_at_idx" ON "action_events"("campaign_id", "created_at");


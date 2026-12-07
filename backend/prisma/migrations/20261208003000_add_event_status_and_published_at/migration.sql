-- CreateEnum
CREATE TYPE "EventStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'ARCHIVED');

-- AlterTable
ALTER TABLE "events"
ADD COLUMN "status" "EventStatus" NOT NULL DEFAULT 'DRAFT',
ADD COLUMN "published_at" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "events_status_created_at_id_idx" ON "events"("status", "created_at", "id");

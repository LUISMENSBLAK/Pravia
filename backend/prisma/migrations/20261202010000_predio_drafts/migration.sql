-- Existing masters retain their identity and remain registered.
BEGIN;
ALTER TABLE "pravia_os"."predios" ADD COLUMN "es_borrador" BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX "idx_predios_owner_drafts"
  ON "pravia_os"."predios"("organization_id", "es_borrador", "created_by", "archived_at", "updated_at");

-- A private draft is not allowed to reserve another user's registry identifiers.
-- The same unique constraints continue to cover all registered properties.
DROP INDEX "pravia_os"."uq_predios_clave_catastral_active";
DROP INDEX "pravia_os"."uq_predios_cuenta_predial_active";
DROP INDEX "pravia_os"."uq_predios_folio_real_active";
CREATE UNIQUE INDEX "uq_predios_clave_catastral_active"
  ON "pravia_os"."predios"("organization_id", lower("clave_catastral"))
  WHERE "archived_at" IS NULL AND NOT "es_borrador" AND NULLIF(btrim("clave_catastral"), '') IS NOT NULL;
CREATE UNIQUE INDEX "uq_predios_cuenta_predial_active"
  ON "pravia_os"."predios"("organization_id", lower("cuenta_predial"))
  WHERE "archived_at" IS NULL AND NOT "es_borrador" AND NULLIF(btrim("cuenta_predial"), '') IS NOT NULL;
CREATE UNIQUE INDEX "uq_predios_folio_real_active"
  ON "pravia_os"."predios"("organization_id", lower("folio_real"))
  WHERE "archived_at" IS NULL AND NOT "es_borrador" AND NULLIF(btrim("folio_real"), '') IS NOT NULL;
COMMIT;

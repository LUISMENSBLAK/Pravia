-- Quote-only price overrides must not alter a linked property's master.
ALTER TABLE "pravia_os"."cotizaciones"
  ADD COLUMN "valores_simulacion_predio" JSONB;

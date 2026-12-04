-- NULL: classification origin unknown (legacy or not yet classified).
-- false: human choice, including an explicit correction to OTROS.
BEGIN;
ALTER TABLE "pravia_os"."carga_temporal_documentos"
  ADD COLUMN "vigencia" "pravia_os"."PredioDocumentoVigencia" NOT NULL DEFAULT 'VIGENTE',
  ADD COLUMN "clasificacion_automatica" BOOLEAN;
ALTER TABLE "pravia_os"."compareciente_documentos"
  ADD COLUMN "clasificacion_automatica" BOOLEAN;
COMMIT;

CREATE TABLE "pravia_os"."predio_indice_paginas" (
  "organization_id" UUID NOT NULL,
  "documento_id" UUID NOT NULL,
  "source_sha256" VARCHAR(64) NOT NULL,
  "schema_revision" VARCHAR(32) NOT NULL,
  "pagina" INTEGER NOT NULL,
  "total_paginas" INTEGER NOT NULL,
  "metodo" VARCHAR(12) NOT NULL,
  "truncada" BOOLEAN NOT NULL DEFAULT false,
  "fragmentos" JSONB NOT NULL,
  CONSTRAINT "predio_indice_paginas_pkey" PRIMARY KEY ("organization_id", "documento_id", "source_sha256", "schema_revision", "pagina"),
  CONSTRAINT "predio_indice_paginas_documento_id_organization_id_fkey" FOREIGN KEY ("documento_id", "organization_id")
    REFERENCES "pravia_os"."documentos" ("id", "organization_id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "predio_indice_paginas_sha_check" CHECK ("source_sha256" ~ '^[0-9a-f]{64}$'),
  CONSTRAINT "predio_indice_paginas_rango_check" CHECK ("pagina" BETWEEN 1 AND "total_paginas" AND "total_paginas" BETWEEN 1 AND 400),
  CONSTRAINT "predio_indice_paginas_metodo_check" CHECK ("metodo" IN ('NATIVE', 'OCR', 'UNREADABLE', 'ERROR')),
  CONSTRAINT "predio_indice_paginas_fragmentos_check" CHECK (jsonb_typeof("fragmentos") = 'array' AND jsonb_array_length("fragmentos") <= 100)
);
CREATE INDEX "idx_predio_indice_paginas_documento" ON "pravia_os"."predio_indice_paginas" ("documento_id", "organization_id");
ALTER TABLE "pravia_os"."predio_indice_paginas" ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE "pravia_os"."predio_indice_paginas" FROM PUBLIC;

-- A draft may retain an unverified client name without creating a person.
ALTER TABLE "pravia_os"."cotizaciones"
  ADD COLUMN "cliente_provisional_nombre" VARCHAR(200);

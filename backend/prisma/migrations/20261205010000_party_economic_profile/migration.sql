ALTER TABLE "personas_fisicas" ALTER COLUMN "actividad_economica" TYPE text;
ALTER TABLE "personas_morales" ADD COLUMN "actividad_economica" text,
  ADD COLUMN "giro" text, ADD COLUMN "admision_extranjeros" varchar(20),
  ADD CONSTRAINT "pm_admision_extranjeros_check" CHECK ("admision_extranjeros" IN ('CON_ADMISION','SIN_ADMISION'));
ALTER TYPE "CatalogoDestinoFuncional" ADD VALUE 'COMPARECIENTE_GENERALES_PF';
ALTER TYPE "CatalogoDestinoFuncional" ADD VALUE 'COMPARECIENTE_GENERALES_VISITANTE';
ALTER TYPE "CatalogoDestinoFuncional" ADD VALUE 'COMPARECIENTE_GENERALES_PM';
ALTER TYPE "CatalogoDestinoFuncional" ADD VALUE 'COMPARECIENTE_CADENA';

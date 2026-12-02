# Fase 1 · PR-01 y PR-02 — Borradores de Predios

## Qué cambió

- **PR-02:** abrir «Nuevo predio» reserva un borrador persistente para el usuario y la notaría actuales. Ya no se intenta crear una ficha definitiva con el formulario vacío (la causa reproducida del error `PREDIO_IDENTITY_REQUIRED` al intentar adjuntar primero). Los documentos pueden vincularse antes de escribir el apodo.
- **PR-01:** «Guardar borrador» y «Mis borradores» permiten recuperar la misma ficha, versión, actividad y archivos al volver a entrar. «Registrar predio» promueve ese mismo registro, sin copiar archivos ni cambiar su ID. Se requiere un dato de identificación en ese momento; no se exige que sea el apodo.
- El catálogo y las selecciones de expedientes y cotizaciones sólo usan predios registrados. El borrador y los documentos que sólo le pertenecen no pasan a ser visibles para otros usuarios por compartir notaría. Los documentos que ya tienen un vínculo independiente no pierden ese acceso.
- Guardados desactualizados y colisiones con identificadores de predios registrados se rechazan sin sustituir el borrador. Reintentar el alta no crea otra ficha ni duplica el registro de auditoría.

## Verificación

- [Recorrido en Chrome](../frontend/e2e/predio-draft-persistence-local.spec.ts): 1 prueba correcta. Alta y adjunto antes de capturar el apodo, guardado, cierre de sesión, reingreso, recuperación, prueba de acceso por persona y notaría, conflicto de edición, colisión de folio, registro sin apodo y recarga. Compara los SHA-256 del archivo original y del recuperado.
- [Integración con PostgreSQL y almacenamiento local](../backend/src/integration/predioDocumentConfirmation.postgresql.integration.test.ts): 2 pruebas correctas. Cubren reanudación del índice, concurrencia, confirmación y conservación de documentos. El proveedor de lectura está simulado; estas pruebas no miden precisión de IA.
- Compilaciones de frontend y backend correctas. Suite de frontend: 656 correctas; suite de backend: 3,116 correctas y 7 omitidas por su configuración preexistente. No hubo hallazgos en el escaneo de secretos.
- La [migración](../backend/prisma/migrations/20261202010000_predio_drafts/migration.sql) se aplicó en PostgreSQL desechable a partir de una copia de sólo el esquema, con todos los registros existentes configurados como no borradores por defecto. Los índices únicos de folio, cuenta y clave catastral siguen vigentes para fichas registradas.

No se ha reconstruido la causa de la ficha histórica concreta mencionada en PR-01; falta su identificador o evidencia del guardado original. Lo corregido corresponde al recorrido reproducible de un alta que ahora sí persiste. Este corte no cierra la Fase 1 ni cambia producción. El estado del resto de requisitos sigue en el [plan maestro](plan-actualizacion-pravia.md).

Para verificar en un ambiente autorizado tras instalar el candidato, abre «Nuevo predio», adjunta un archivo sin llenar el apodo y guarda el borrador. Cierra sesión, vuelve a entrar y abre el registro desde «Mis borradores». Comprueba que el documento sigue ahí. Captura, por ejemplo, un folio real único, registra el predio y confirma que aparece en el catálogo, ya no en borradores. No hay que enviar el archivo a IA para esta prueba de persistencia.

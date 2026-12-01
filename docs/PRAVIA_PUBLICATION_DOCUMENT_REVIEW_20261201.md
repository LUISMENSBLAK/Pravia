# Publicación de revisión documental e ISR — 1 de diciembre de 2026

## Alcance autorizado

El usuario solicitó subir a `main` todos los cambios del lote local validado y publicarlos en el backend Render y frontend Netlify existentes. Se incluyen extracción compartida y revisión ampliada, protecciones de Predios, clasificación/ciclo de documentos de Comparecientes, los ajustes ISR del lote anterior, pruebas y matrices de pendientes. Los originales y resultados con datos personales de QA quedan fuera del repositorio.

No se declara completado todo el Word ni sus funcionalidades aún pendientes. La publicación no habilita timbrado fiscal real, no presenta declaraciones ni ejecuta operaciones financieras de clientes. Se conserva la autorización previa de continuar sin esperar un respaldo nuevo; no se afirma un backup de este corte.

## Evidencia previa

- Backend: 265 archivos; 3.090 pruebas aprobadas, 0 fallos, 7 omitidas.
- Frontend: 80 archivos; 645 pruebas aprobadas y 0 fallos; TypeScript/Vite aprobados.
- Compilación backend aprobada y código compilado cotejado con las protecciones finales de cifras y periodos.
- Cotejo visual y pruebas reales del proveedor con 12 originales, hashes intactos; detalle en `PRAVIA_DOCUMENT_EXTRACTION_REVIEW_20261201.md`.
- Al preparar el despliegue se añadió exclusivamente la migración `20261201010000_document_review_routing_profile` al final de la lista fija del arranque existente. No se elimina ningún control de historial, checksum, tenant/servicio o entorno. Las pruebas del arranque verifican que, con el corte anterior aplicado, sólo ésta queda permitida.
- La migración de ruta conserva precios, saldo, permisos y rutas principales; sólo añade revisión si el modelo ya está habilitado, aprobado y tiene costo vigente. Probada con PostgreSQL local y rollback.

## Publicación

Preparación iniciada; los identificadores de commit, builds y resultados productivos se incorporarán tras verificarlos. No se sustituye un resultado observado por el simple inicio de un deploy.

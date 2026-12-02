# Fase 1 · PF-02 — Visor de PDF escaneados

## Defecto y corrección

El visor marcaba una página como lista aunque PDF.js hubiera omitido las imágenes JBIG2/CCITT. Los tres originales auditados conservaban su SHA-256 al descargarse: el problema era el renderizado del navegador, no la carga ni el almacenamiento.

El visor ahora apunta a los decodificadores JavaScript JBIG2/CCITT y JPEG 2000 de la misma versión instalada de PDF.js. Vite los sirve solo al necesitarlos, con sus nombres exactos y en una ruta versionada. Esto funciona con la política de seguridad de producción sin permitir WebAssembly ni evaluación dinámica en esa política. No cambia la descarga, el control de acceso, los permisos, ni convierte/reescribe los PDF.

## Evidencia

- Antes de la corrección, la regresión sintética reproducía un lienzo cargado sin imagen: contraste de 0 entre centro y margen.
- Pasaron los dos recorridos en Chrome de desarrollo y los dos sobre el build con la política de seguridad real. La prueba mide contraste en patrones sintéticos Group 4 y JPEG 2000; en los PDF reales verifica páginas con contenido, cambio de escala, decodificador cargado y ausencia de errores de inicialización. La prueba no genera capturas, videos ni trazas de los originales.
- La compilación incluye ambos decodificadores y sus licencias, idénticos al paquete instalado; los encabezados de producción no cambiaron. La regresión completa del frontend pasó: 655 pruebas en 82 archivos.
- Los tres originales se comprobaron en QA con PostgreSQL y almacenamiento locales, sin IA externa. El SHA-256 de la descarga coincidió en los tres casos.

## Cómo reproducir

En un entorno local aislado, abrir un PDF escaneado desde una ficha en Comparecientes, comprobar que el texto y las imágenes aparecen al ampliar y que se puede descargar el original. Para repetir la prueba automatizada, usar `e2e/pdf-scan-decoding-local.spec.ts` con `playwright.local.config.ts`, `PRAVIA_PDF_SCAN_QA=1`, la URL de PostgreSQL que acepta la prueba y el frontend local en los puertos 5186 (desarrollo) o 5187 (build). El recorrido con originales es opcional: pasar los tres archivos privados en `PRAVIA_PDF_SCAN_QA_PASSPORT`, `PRAVIA_PDF_SCAN_QA_CSF` y `PRAVIA_PDF_SCAN_QA_BIRTH`; nunca subir esos archivos a Git ni usar producción como destino. La prueba sobre el build aplica el encabezado real de seguridad a la página y al worker.

## Alcance

PF-02 queda verificado localmente en los casos indicados. El visor no mejora la resolución del original ni certifica precisión de OCR. No hay migraciones, nuevas dependencias, cambios normativos, push ni deploy. La Fase 1 no está cerrada: siguen los demás IDs de urgencias del [plan maestro](plan-actualizacion-pravia.md), incluida la creación de borradores de Predios y la reproducción con el lote societario exacto.

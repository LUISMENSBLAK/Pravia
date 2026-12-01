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

## Publicación verificada

- Commit funcional en `main`: `e839e22b0383a843f92c6f110d9da3705d5f7f87`, 52 archivos y todos los cambios pendientes del lote. No se subieron los originales ni credenciales.
- [GitHub Actions 46635198427](https://github.com/LUISMENSBLAK/Pravia/actions/runs/46635198427): los cinco jobs finalizaron aprobados: backend, frontend, contenedor Linux productivo con probes documentales, bootstrap de base vacía y análisis de secretos.
- [Render dep-dc7arjtg1s2s73b1p87g](https://dashboard.render.com/web/srv-d9ts149t0dsc73c0e540/deploys/dep-dc7arjtg1s2s73b1p87g), mismo commit `e839e22`, **Deploy succeeded | Live**, duración 1 minuto 47 segundos. Lanzado desde Safari en el servicio existente, sin cambio de plan.
- Logs Render: a las 12:23:14 CET se observó `Applying 1 allowlisted migrations` y a las 12:23:24 CET `Database migration history verified; API startup allowed`. Arranque y health check correctos.
- [Netlify 6b0ead1697fbfa4abc41246a](https://app.netlify.com/projects/pravianetwork/deploys/6b0ead1697fbfa4abc41246a), mismo commit `e839e22`, **Published**, build de 40 segundos. Netlify publicó automáticamente. La pantalla inicial retenía datos antiguos de bloqueo; tras actualizar se verificó la configuración real con auto publishing encendido. No se cambió esa configuración.
- El sitio público y el permalink de ese build sirven el mismo conjunto de assets: entrada `/assets/index-DKdv1Tp9.js` y estilos `/assets/index-JNTf_DRq.css`.

## Smoke posterior a publicar

- HTTP 200 y `api/database/storage=ok` tanto en `https://pravia-api.onrender.com/health` como en `https://pravianetwork.netlify.app/api/health`; base y almacenamiento cloud.
- Safari recargó el sitio después del arranque del nuevo backend sin perder la sesión. Agenda, listado y ficha de Comparecientes, Predios e ISR cargaron.
- Se comprobó que la ficha publicada ofrece los nuevos botones de clasificación. El diálogo mostró tipo, vigencia e independencia de INE/pasaporte/residencia; se cerró con **Cancelar**, sin guardar cambios.
- El smoke no creó registros de clientes, no alteró clasificaciones, no movió dinero, no presentó declaraciones, no envió originales a IA ni timbró facturas.
- La conexión directa de PostgreSQL desde esta máquina no estuvo disponible; la aplicación de la migración se verificó desde los logs del contenedor autorizado de Render. No se ejecutó SQL alternativo ni se eludieron restricciones de red.

Las notas de cierre posteriores sólo documentan estos resultados; no cambian el código funcional desplegado. Los pendientes y ambigüedades documentales descritos en la matriz continúan siendo pendientes, no se convierten en funciones completas por publicarlas.

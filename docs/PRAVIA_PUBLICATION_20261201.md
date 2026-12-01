# Publicación PRAVIA — 1 diciembre 2026

## Resultado verificado

El usuario autorizó publicar todo el lote y continuar expresamente sin esperar un respaldo nuevo. No se afirma que exista un respaldo de este corte ni una prueba de recuperación productiva.

- GitHub: todos los cambios funcionales están en `main`, corte `85170598ab7c999928470f944a364ecc4c9059f8`. [CI de main](https://github.com/LUISMENSBLAK/Pravia/actions/runs/46545375694): cinco jobs aprobados.
- Render existente `pravia-api`: [deploy dep-dc71cgh5efls73f6jm4g](https://dashboard.render.com/web/srv-d9ts149t0dsc73c0e540/deploys/dep-dc71cgh5efls73f6jm4g), commit `8517059`, estado «Deploy succeeded / Live». Se activó desde la sesión autorizada de Safari. No se creó servicio ni se contrató otro plan.
- Netlify existente `pravianetwork`: [deploy 6b0e1178e1f9bf7a7b4c8e2f](https://app.netlify.com/projects/pravianetwork/deploys/6b0e1178e1f9bf7a7b4c8e2f), «Published deploy», frontend funcional `9f2efb5`. Los commits posteriores sólo cambian el arranque/dependencias del backend. El sitio público sirve `index-DFM42NTk.js`, igual al permalink del build; antes servía `index-C5Oruzl-.js`.
- Se retuvo temporalmente el frontend hasta verificar el backend y después se restauró la publicación automática original de Netlify. No quedó bloqueado.

## Migraciones

El arranque del contenedor conserva Prisma CLI como dependencia de ejecución y aplica sólo las cuatro migraciones del corte mediante el ledger y los bloqueos de Prisma. Está acotado al servicio Render, rama main y proyecto NOTARYPROY existentes. Rechaza huellas divergentes, historial fallido o migraciones pendientes ajenas al conjunto; no ejecuta SQL ad hoc ni expone secretos.

Render registró «Applying 4 allowlisted migrations» y luego «Database migration history verified; API startup allowed». Las migraciones agregan nombre provisional a Cotizaciones, simulación de valores del predio a Cotizaciones, origen de mapeo configurado e índice OCR persistente de páginas. No se afirma que se restauró la base ni se exportó un dump nuevo.

## Comprobaciones tras publicar

- Salud pública directa Render y a través de Netlify: API, PostgreSQL y Storage `ok`; base y almacenamiento cloud.
- Safari cargó el paquete frontend nuevo, conservó la sesión y mostró Agenda tras recargar.
- Diez consultas autenticadas de sólo lectura devolvieron HTTP 200, antes y después de publicar el frontend: sesión, Comparecientes, Predios, Expedientes, Cotizaciones, Agenda, resumen financiero, estado fiscal, Biblioteca y conversaciones del asistente.
- El smoke no creó clientes, movió dinero, llamó al proveedor IA ni timbró comprobantes.

## Límites conservados

Publicar no convierte en completadas las homologaciones pendientes de la [cola de release](PRAVIA_COLA_RELEASE.md). Facturama Sandbox registró el CSD pero rechazó el RFC del emisor al timbrar; no existe un CFDI de ese intento. PAC fiscal real no se habilitó en este despliegue. Complementarias, revisión real de Proyección y los demás casos aún no verificados siguen con sus límites y confirmación humana. No se presentaron declaraciones reales.

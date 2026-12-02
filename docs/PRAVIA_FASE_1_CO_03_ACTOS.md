# Fase 1 · CO-03 — Quitar y reemplazar actos en una cotización

## Cambio

En «Actos de la cotización», se puede cancelar, confirmar el retiro o elegir un reemplazo del catálogo. La acción sólo está disponible en borrador o elaboración. Una vez enviada, aceptada o convertida, la cotización conserva sus actos. No se toca el acto del prospecto, no se reescribe el presupuesto y no se cambia una versión emitida. El reemplazo conserva el orden y ambas acciones quedan en auditoría.

El backend verifica permisos, catálogo y estado en la misma transacción; rechaza cambios contra una relación retirada o reemplazada. Actualiza la fecha de edición para impedir que se apliquen propuestas de IA preparadas con el acto anterior. Las cotizaciones con historial contractual ya no presentan el acto del prospecto como si aún estuviera vinculado después de retirarlo. Las históricas sin flujo contractual conservan la referencia de compatibilidad.

## Pruebas y alcance

- [Recorrido Chrome + API + PostgreSQL](../frontend/e2e/quote-act-revision-local.spec.ts): 1 prueba correcta con datos sintéticos, incluyendo cancelar, cambiar, recargar, quitar, comprobar el filtro, volver a agregar y registrar entrega en el flujo contractual. Verificó rechazo de un acto no disponible para la notaría, duplicado, cambio sobre relación ausente, propuesta IA desactualizada y modificación tras la entrega. Comprobó que auditoría, presupuesto y prospecto conservan su integridad. No hubo envío externo ni llamada a IA.
- [Selector](../frontend/src/tests/QuoteActSelector.test.tsx): 3 pruebas correctas (agregar, cancelar/conflicto y sólo lectura). Regresión focal de pantallas de Cotizaciones y Predios: 58 correctas. Backend: 42 correctas en permisos y propuestas de IA.
- Sin migración, sin reglas fiscales nuevas y sin cambio en producción. CO-03 pasa localmente; no sustituye la aceptación de CO-01 y CO-02 ni cierra la Fase 1.

Para verificar la función, abre una cotización en preparación, selecciona «Cambiar» o «Quitar» al lado de un acto y confirma. Recarga para comprobar que se conserva el cambio. Si el acto era la base de honorarios o derechos ya capturados, revisa esos conceptos antes de enviar: el sistema no los cambia por su cuenta.

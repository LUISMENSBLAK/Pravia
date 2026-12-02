# Fase 1 · CO-01 y CO-02 — Cliente y valores de operación en Cotizaciones

## Qué cambió y qué se comprobó

- **CO-01:** la actualización de la lista de cotizaciones ya no roba el foco del campo Cliente mientras se escribe. Una coincidencia de nombre no vincula una ficha por sí sola: el usuario puede guardar el texto provisional o seleccionar explícitamente a un compareciente. Con el nombre provisional se pudo elaborar, registrar la entrega manual y aceptar una cotización. La conversión se rechazó hasta que se indicó un compareciente activo, y luego creó un expediente con su ID sin duplicarlo.
- **CO-02:** al vincular un predio se espera la revisión actual de la cotización antes de habilitar los importes. Si la cotización cambia mientras el formulario está en edición, se conservan los importes a la vista y se bloquea un guardado sobre la nueva revisión. Se guardó primero el valor manual de $1,900,000 sin vínculo; con un predio de $2,000,000 se guardaron $2,500,000 de operación y $2,200,000 de catastro sólo para la cotización. Los valores persistieron al recargar. También se comprobó que la conversión reutiliza el mismo ID del predio y no modifica su ficha.

## Evidencia

- [Chrome + API + PostgreSQL](../frontend/e2e/quote-act-revision-local.spec.ts): 2 pruebas correctas (CO-01/CO-02 y regresión CO-03), con datos sintéticos, sin enviar correos ni llamar a IA.
- Regresión focal de Cotizaciones, selector de actos y Predios: 63 pruebas correctas. Compilación del frontend correcta.
- Sin migración, sin reglas tributarias nuevas, sin push y sin despliegue. Los demás IDs de Fase 1 se siguen comprobando por separado en el [plan maestro](plan-actualizacion-pravia.md).

Para verificar en un ambiente autorizado, guarda una cotización escribiendo un cliente y otra seleccionándolo. En la primera guarda un importe sin predio; luego vincula uno y captura importes alternativos en «Valores de simulación». Recarga y compara los importes con «Ver ficha maestra». Si avanzas hasta «Convertir», la acción exige elegir el compareciente en la primera cotización.

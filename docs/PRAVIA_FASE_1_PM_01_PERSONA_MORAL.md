# Fase 1 · PM-01 — Alta y recuperación de persona moral

El recorrido [Chrome + API + PostgreSQL local](../frontend/e2e/persona-moral-registration-local.spec.ts) comprobó, con documentos sintéticos:

- Alta de persona moral desde la interfaz, sin registro de persona física ni CURP.
- Carga de acta constitutiva y constancia fiscal con conservación de los bytes originales, verificada con SHA-256.
- Lectura fiscal local, propuesta de RFC con su fuente y ausencia de escritura en la ficha antes de confirmar.
- Edición de razón social, guardado de los datos revisados, cierre de sesión y reapertura de la misma ficha con ambos archivos.

No se ejecutaron llamadas pagadas ni se modificó producción. PM-01 queda verificado para este recorrido. La prueba no acredita la extracción de protocolo, poderes, actas societarias reales, estructura de propiedad ni domicilio social, que requieren sus propios casos y evidencia. Los archivos usados para este recorrido no sustituyen los originales de persona moral que menciona el documento maestro.

La suite general del frontend pasó 661 pruebas y su compilación fue correcta.

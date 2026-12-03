# Fase 1 · PF-05 — Prioridad del comprobante del titular

Cuando se leen dos comprobantes, el que coincide con el titular de la ficha tiene prioridad sobre otro comprobante clasificado por el usuario pero sin titular corroborado. El nombre del archivo no decide. Un número exterior que falte no se completa con el domicilio del tercero, el Anexo 3 ni la constancia fiscal. La constancia fiscal sigue siendo la fuente del domicilio fiscal cuando aporta ese dato.

La prueba reproduce el orden de carga en ambos sentidos, exige conservar el origen y la página del comprobante correcto y verifica que no se mezclen componentes. Se mantienen los casos de comprobantes contradictorios y la propuesta marcada para revisión cuando sólo se clasificó un comprobante cuyo titular no está corroborado.

Esta regresión verifica la selección después de leer los documentos; todavía no acredita el OCR del recibo original. Sigue sin modificarse el último tramo de la jerarquía sin comprobante: el código vigente coloca Generales antes de CSF, pero el documento maestro pide CSF antes de Generales y solicita confirmación cuando el código discrepa.

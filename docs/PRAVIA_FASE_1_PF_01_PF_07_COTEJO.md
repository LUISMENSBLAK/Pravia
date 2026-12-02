# Fase 1 · PF-01 y PF-07 — Cotejo de identidad con originales

## PF-01: nombre y segundo apellido

El OCR local ahora recupera los grupos de nombres y apellidos de la zona de lectura mecánica del pasaporte, siguiendo la estructura del [Doc 9303, parte 4, de la OACI](https://www.icao.int/publications/documents/9303_p4_cons_en.pdf#page=25). Los dígitos de control de la segunda línea comprueban consistencia de formato, no la autenticidad del documento ni la exactitud del nombre. Para separar apellidos se exige que el acta de nacimiento muestre las columnas de la persona registrada y que nombre y apellidos coincidan con los grupos del pasaporte. Un apellido compuesto se mantiene como una unidad. Si el acta es de otra persona, no hay columnas legibles o dos actas ofrecen segmentaciones distintas, no se completa por esta regla. Las propuestas llevan el pasaporte y la página como origen, con el acta de cotejo en el fragmento. Se requiere revisión humana.

Se ejecutaron la extracción y la consolidación locales con los seis originales proporcionados. El nombre, los dos apellidos y el nombre completo calculado coincidieron con el resultado esperado; el segundo apellido citó el pasaporte y el cotejo del acta. También se propuso la autoridad emisora mexicana. No se envió ningún archivo a IA externa. En modo local quedaron fuentes que no se analizaron por completo; la comprobación no certifica que hayan completado todos los campos del formulario. No se incluyeron nombres de personas, identificadores, originales ni trazas privadas en Git.

## PF-07: vigencia

Una fotografía de identificación pasa a la segunda lectura aunque se haya cargado con categoría genérica cuando el primer perfil reconoce INE o pasaporte por contenido. Una INE reconocida por OCR local, pero sin vencimiento, activa también esa revisión cuando la IA y la escalación están habilitadas. El recorrido con proveedor simulado verifica la solicitud de la segunda lectura, no su exactitud en originales. Si persiste el faltante, el usuario ve una indicación de cotejar el anverso.

En las dos fotos reales de la INE el OCR reconoció la identificación. Una prueba independiente de contraste hizo visible al lector el rótulo y el primer año, pero **no recuperó de forma fiable el segundo**. No se integró el recorte ajustado a esa foto ni se completaron años por conjetura. PF-07 continúa pendiente de validación de la lectura real de punta a punta. La convención de fechas sigue pasando sus regresiones con evidencia rotulada.

## Reproducir

En una instancia autorizada, adjuntar el pasaporte y el acta al mismo borrador, en conjunto con el resto de fuentes, y revisar la procedencia del segundo apellido en la propuesta antes de guardar. Para la INE, revisar ambas fotos y comprobar que las fechas sólo se completen cuando la vigencia se pueda cotejar. Los casos sin acuerdo permanecen para revisión. No se cambió el esquema ni producción.

La regresión final focal del backend pasó 99 pruebas y omitió una optativa. La compilación del backend pasó. El corte amplio del backend pasó 3,121 pruebas y omitió siete por configuración; se inició antes de incorporar las tres pruebas adicionales de cotejo, incluidas en la regresión focal.

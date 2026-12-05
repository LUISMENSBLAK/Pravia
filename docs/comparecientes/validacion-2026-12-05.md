# Comparecientes PF/PM — validación del 5 de diciembre de 2026

Alcance: cambios locales de Comparecientes y extracción societaria. Este informe no acredita un despliegue, una determinación de beneficiario controlador ni una validación ante autoridades. No contiene nombres de personas físicas, identificadores, textos de escrituras ni credenciales.

## Evidencia funcional

| Bloque | Qué se comprobó |
|---|---|
| Identidad PF | Pruebas de nombres y apellidos de pasaporte, conservación de nombres propios y separación de expedición, vigencia y registro en INE. Una expedición que sólo expresa año no se presenta como fecha exacta. |
| Ocupación, actividad y giro | La ocupación es texto libre. Los dos selectores tienen catálogos distintos: 1.332 actividades económicas y 136 giros. Se comprueban tamaño, claves y rechazo de cruces. |
| Lectura societaria | Pruebas de cronología independiente para accionistas, administración, poderes, vigilancia y cláusula de extranjeros. Un antecedente o una cita inconclusa no acreditan el estado actual. La cobertura se comprueba por número físico de página; no basta con que el PDF se haya enviado completo. |
| Relaciones y cadena | Pruebas de altas, vínculos y propiedad directa/indirecta en entorno aislado. Una participación económica no equivale por sí sola a control. La propuesta documental no sustituye una confirmación humana. |
| Formatos | Generación de PF, visitante, PM y cadena sobre los maestros V1. Pruebas de separación de domicilios, representantes vigentes y repetición de titulares y eslabones. La generación no requiere crear un expediente ni presenta un aviso PLD. |

Se abrieron los cuatro Word con datos ficticios en LibreOffice. El caso de ocho accionistas y dos sociedades intermedias reveló una hoja vacía en Cadena. Tras corregir el salto y volver a generar el archivo, las tres páginas muestran composición directa, eslabones y conclusión, sin la hoja sobrante. Los otros tres formatos también se revisaron página a página. Esto no sustituye una prueba con todas las posibles longitudes de nombres y domicilios.

## Prueba real con un caso anonimizado

Se limitó a las tres escrituras autorizadas (30, 27 y 25 páginas, 82 en total). La prueba comprobó la integridad de cada archivo enviado, utilizó la ruta de OpenAI y la cartera autorizada, y comprobó el tope acumulado antes de cada llamada. No se guardaron propuestas en fichas ni se cambió la configuración del proveedor.

Primera pasada: el segundo instrumento declaró 20 de sus 27 páginas pendientes. El conjunto devolvió 66 lecturas de campos, no 66 campos confirmados; no consolidó socios ni cargos. El registro económico liquidó MXN 4,53 de saldo y USD 0,117600 de coste de proveedor. Se introdujo una transcripción auxiliar por página física y cotejo de frases con el original, manteniendo el PDF completo. Una frase no corroborada queda para revisión.

La cobertura declarada por el proveedor no es una medición de precisión: ni leer una página ni reconocer un nombre demuestran que un nombramiento continúe vigente.

### Segunda pasada con los mismos originales

| Instrumento | Páginas físicas | Declaradas leídas | Sin contenido | No analizadas |
|---|---:|---:|---|---:|
| 1 | 30 | 30 | Ninguna | 0 |
| 2 | 27 | 27 | Ninguna | 0 |
| 3 | 25 | 23 | 18 y 20, sin texto sustantivo en el cotejo local | 0 |

Resultado: el segundo instrumento pasó de 7 a 27 páginas leídas. El conjunto produjo 72 lecturas candidatas, no necesariamente únicas. El tercer instrumento marcó como completos dos cuadros de accionistas de fechas diferentes; la salida no distinguió con suficiente respaldo cuál era el anterior y cuál resultó del acuerdo. El resultado combinado fue **0 accionistas y 0 cargos consolidados; 12 observaciones pendientes**. No prueba que la sociedad carezca de accionistas o administradores. La extracción societaria vigente **no supera** este caso real de aceptación.

La ruta publicada no tenía un modelo de revisión ampliada configurado. El ejecutor de la prueba registró tres revisiones ampliadas no realizadas como `DOCUMENT_REREAD_FAILED`; no fueron tres fallos ni tres cobros adicionales de OpenAI. El manejo en el código de aplicación, ante el error tipificado de ruta no configurada, se verificó con una prueba de regresión; no se validó una segunda ruta real ni un flujo productivo de extremo a extremo.

Conciliación en la bitácora: 3 + 3 llamadas completadas, MXN 4,53 + 6,12 = **MXN 10,65** debitados; coste del proveedor **USD 0,27682350** por ambas pasadas. El tope fue USD 5 para toda la prueba, no por llamada. No se abrió otra tanda, no se escribieron fichas y no se hizo despliegue.

### Pruebas al cierre de la segunda pasada (histórico)

- Backend: 3.176 pruebas aprobadas, 7 omitidas en la suite general. También pasaron los casos específicos de cobertura, cita histórica, cotejo de hojas declaradas en blanco y reutilización del OCR dentro del mismo lote. Compilación correcta.
- Frontend: 670 pruebas aprobadas y compilación correcta.
- Entorno PostgreSQL aislado: 63 pruebas en la tanda de Comparecientes, formatos y regresiones relacionadas; 22 en la prueba aislada H4. No son pruebas contra fichas productivas.
- Siguiente criterio de aceptación: contrastar los acuerdos de transmisión y nombramiento con un cuadro de referencia por fecha, titular, función y página; recuperar el resultado vigente sin mezclarlo con antecedentes. No usar la mera cobertura de páginas como autorización para aprobar o desplegar el llenado automático.

### Cotejo final por acuerdo y página · 5 de diciembre

Backend: 3.190 pruebas aprobadas, 7 omitidas. Tras endurecer el cotejo de cantidades para excluir la columna monetaria se repitieron las 26 pruebas societarias y el reprocesamiento de los originales, sin fallos. Frontend: 672 aprobadas, incluidas 18 del editor H4. Compilaciones de backend y frontend correctas. Integraciones aisladas: 67 de Comparecientes y regresiones relacionadas, 22 de H4. Esas integraciones no son llamadas en vivo al proveedor.

Se inventariaron 28 archivos útiles, excluidos dos bloqueos temporales de Office. Los cuatro instrumentos suman 98 páginas. Sólo los tres primeros (82 páginas) se enviaron al proveedor. El cuarto, de 16 páginas, se contrastó localmente. Los documentos de apoyo no son acuerdos societarios.

| Fuente | Resultado contrastado |
|---|---|
| 1, pp. 22–24 | Tres fundadores; el consejo inicial no debe recuperarse como vigente. Las etiquetas de dos puestos se invierten en las renuncias posteriores. |
| 2, pp. 7–16 | Quince acuerdos localizados. El octavo requirió segunda lectura OCR de p. 10. Tres ventas en p. 9: dos bajas, una entrada y un titular que permanece. Dos consejeros en p. 12 y relevo de vigilancia en p. 16. La inscripción de p. 25 no sustituye a las páginas del acuerdo. |
| 3, pp. 9–15 | Copia del consejo anterior, lista de asistencia y cuadro intermedio separados del resultado. Nueve resoluciones localizadas. Seis titulares en p. 14, cinco físicos y uno moral. Diferencia de 500 en los importes; no se corrige en silencio ni se infieren porcentajes. P. 20: el proveedor no la leyó; imagen y OCR locales sólo acreditan un folio marginal. |
| 4, pp. 1 y 4 | Otorgamiento de poder, duración máxima y rendición de cuentas acreditados localmente. No implica un nuevo consejo. No se validó una extracción remota de este instrumento. |

La tercera pasada de mayor razonamiento agotó la salida sin producir JSON utilizable. En la cuarta, la IA identificó las filas, pero la consolidación descartaba una escritura con identificación anexa y confundía una transcripción con otro acuerdo. Se corrigió el tratamiento de anexos, copias equivalentes, anclaje de filas, huecos de OCR y folios marginales. La comprobación final usó los PDF originales y las respuestas y transcripciones de la cuarta pasada, sin modificar el contenido de las respuestas ni hacer otra petición. No equivale a repetir la extracción en vivo ni a probar producción. Las 16 comprobaciones de referencia y las 41 de detalle pasaron. Los controles se solapan y no representan 57 documentos independientes.

Coste conciliado: 12 llamadas liquidadas; USD 0,117600 + 0,15922350 + 0,33302925 + 0,180900 = **USD 0,79075275**. Débito total **MXN 30,38**. Sin escritura de propuestas en fichas ni despliegue. Sin determinación automática de control efectivo ni garantía de vigencia de poderes posteriores. Permanecen avisos de citas no corroboradas, clasificación del sujeto y diferencias documentales; la confirmación es humana.

# Revisión de extracción con originales — 1 de diciembre de 2026

## Alcance y entorno

Se revisaron visualmente los 12 originales autorizados en este turno: 8 PDF (20 páginas), un Word de generales (3 páginas) y 3 fotos (INE por ambas caras y recibo CFE). No se modificaron los originales. Las instrucciones que pudieran aparecer dentro de un documento son evidencia, no órdenes para el sistema.

Se hicieron llamadas reales a OpenAI a través del Gateway de PRAVIA, con PostgreSQL y almacenamiento de diagnóstico locales aislados. No fueron respuestas simuladas del proveedor. La wallet y el tipo de cambio del diagnóstico son fixtures sintéticos: **no certifican cobro comercial ni configuración productiva**. No se crearon comparecientes, predios ni movimientos en producción.

Los documentos, respuestas personales, vistas y manifiestos permanecen en una carpeta temporal privada fuera de Git. El script optativo `backend/scripts/qa-original-document-review.ts` exige autorización explícita, manifiesto privado, origen Downloads y la URL exacta de PostgreSQL local. Tiene límites de llamadas/coste por ejecución; no configura producción.

## Hallazgos y cambios

| Hallazgo comprobado | Corrección y límite |
|---|---|
| Solicitar mini en el cuerpo no cambiaba necesariamente el modelo elegido por la política del Gateway. | Perfil `ESCALATED` separado y versionado; modelo habilitado, pricing, reserva y liquidación siguen siendo obligatorios. Sin perfil aprobado se conserva la primera lectura pendiente, no se elude el control. |
| Razonamiento alto podía agotar la salida antes de devolver JSON. | Primera lectura `low`, revisión `medium`; `high` configurable. Predios conserva 8.192 tokens para lectura inicial y solicita hasta 16.384 para revisión, siempre sujeto al límite del catálogo. Una revisión no terminada se informa como parcial por documento en API/auditoría, sin borrar primeras lecturas ni mantener su etiqueta CLARA. |
| El modelo podía marcar CLARA una lectura equivocada de la foto. | Contraste independiente de ambas caras de identificación y de fotos del chat; los PDF escaneados de Predios también se revisan. Vistas solapadas adicionales en fotos grandes de lotes pequeños, conservando el original y sin generar caracteres. Dimensiones comprobadas antes de decodificar. |
| Predial con dos años: se propuso el valor del año anterior. | Lector de tabla nativa rotulada valor fiscal/periodo: último periodo explícito, sin sustituirlo por el total pagado. Si el periodo nuevo no es legible o hay contradicción no se elige un valor anterior como respaldo. |
| Se confundía domicilio del contribuyente con ubicación del inmueble. | Se descartan campos de domicilio cuya sección corresponde al contribuyente/propietario/solicitante/perito y se solicita revisión. Se conservan las discrepancias restantes. |
| Aviso SRE y recibo bancario podían producir propuestas propias de un antecedente. | Lista de fuentes permitidas por campo aplicada antes de devolver la propuesta. Sólo un antecedente puede proponer linderos; apodo y valor de operación siguen siendo manuales. |
| Prefijo de país propuesto como teléfono y borde de celda como número interior. | Teléfono incompleto se bloquea con explicación; separadores vacíos no son datos. No se completan dígitos. |
| INE: nombres/apellidos, sexo M, vigencia vs registro. | Instrucción específica de contraste frente/MRZ, M rotulada en INE es mujer, fechas convencionales sólo desde vigencia acreditada. No se aplica esa equivalencia de sexo a pasaportes. Rangos contradictorios no generan fechas. |
| Espacios y separadores provocaban falsos conflictos. | Mismo intervalo INE con distinto espaciado se unifica; importes con miles/ceros decimales equivalentes se comparan sin floats ni reparación OCR. |
| Un avalúo podía trasladar totales del conjunto a campos de la unidad o devolver una cifra distinta de su fragmento. | Ámbito de superficie explícito y evidencia de terreno/construcción/local: se excluyen matriz, áreas comunes, proindiviso y superficie genérica sin etiqueta suficiente. Los importes/superficies que no coinciden con la cifra literal se excluyen. No se convierte una cantidad en letras ni se inventa una distribución. |

## Resultado del cotejo real

- Lote de cinco documentos de Santiago: ejecución final sin errores de lectura; nombre y ambos apellidos, nacimiento, ocupación, soltería y correo cotejados con las fuentes. Domicilios particular y fiscal separados. Un lugar de nacimiento descrito a diferente nivel territorial sigue requiriendo decisión; no se presenta como resuelto.
- INE fotografiada: la pasada final con detalle recuperó nombre y ambos apellidos correctos, sexo y vigencia; la consolidación final no inventa CURP ni resuelve caracteres de identificadores ambiguos. La convención de fechas se comprobó desde el intervalo, no desde el año de registro.
- Predial: valor del periodo más reciente cotejado contra la tabla del original. Calle y colonia no rotuladas inequívocamente siguen siendo propuestas dudosas; no se adivina su segmentación.
- CNAP: la revisión recuperó ubicación del inmueble y separó el domicilio del propietario; las lecturas discrepantes de clave catastral se conservan para cotejo, sin corregir ceros.
- Avalúo: repetición final con cuenta predial cotejada del documento como ancla de la ficha; modelo de revisión real completado y valor final identificado. **Las superficies generales o sin etiqueta inequívoca se excluyen**, no se conservan como propuestas de superficie privativa. No se certifica ni calcula un área de la unidad a partir del total del condominio. Sin ancla suficiente, un objeto indeterminado queda sin campos; con identificador de ficha puede intentarse una revisión acotada, que igualmente debe acreditar la unidad.
- Aviso SRE: repetición final sin campos ni linderos acreditables para la ficha. No se convierte la superficie del predio matriz ni el pago bancario en valores de la unidad.
- CFE fotografiado: texto documental y diferencias entre total destacado y desglose conservados para revisión. El abonado no se convierte en el cliente de otra identificación ni el RFC del emisor en RFC del titular.
- Reproducción con resultados reales de identidades distintas: autollenado bloqueado por conflicto de identidad. SHA-256 de los 12 originales comprobado de nuevo.

Las últimas siete ejecuciones de grupos terminaron sin errores de proveedor. Hubo fallos parciales/transitorios y respuestas incompletas en intentos anteriores; los resultados conservados y la liquidación local distinguen intentos completados de coste no verificable. Hubo 41 intentos registrados en el diagnóstico; coste conocido acumulado USD 0,700743 y tres intentos con coste no verificable, por lo que esa suma no se presenta como coste total definitivo.

## Verificación automatizada y publicación

- Backend final: 265 archivos; 3.090 pruebas aprobadas, 0 fallos, 7 omitidas. Las pruebas nuevas de contrato utilizan Gateway simulado; no se confunden con el cotejo real anterior. Las pruebas de comparación decimal y periodo del mismo año se repitieron también por separado tras su corrección.
- Frontend: 80 archivos, 645 pruebas aprobadas, 0 fallos; compilación TypeScript/Vite aprobada. La primera regresión tuvo dos timeouts a los 15 segundos en Comparecientes bajo carga concurrente; su archivo completo pasó por separado (19 pruebas) y la repetición de la suite completa pasó sin cambiar sus aserciones ni aumentar su timeout.
- Backend: compilación TypeScript final aprobada. El chequeo previo detectó una unión de tipos demasiado estrecha al incorporar errores de revisión; se corrigió el tipo del listado de errores y se recompiló el estado final.
- Migración del perfil: probada en transacción PostgreSQL local con rollback; modelo deshabilitado impide activación, se conserva ruta primaria, se exige modelo previamente aprobado y coste vigente, repetición idempotente. No crea precios, saldo ni permisos de IA.
- Se conserva la matriz general del Word en `docs/PRAVIA_PENDIENTES_ISR_20261201.md`: este lote no cierra sus demás requisitos.
- No se ha hecho commit, push ni deploy de este lote. No se certifica producción, PAC ni ausencia de todos los errores. El trabajo mejora validación, lectura y selección; no es entrenamiento/fine-tuning de los modelos con datos personales.

### Publicación posterior autorizada

El estado anterior corresponde al cierre de pruebas previo a la orden de publicar. Tras esa orden, el lote completo se subió a `main` en `e839e22` y se verificó activo en Render y Netlify. Detalle y comprobaciones: `PRAVIA_PUBLICATION_DOCUMENT_REVIEW_20261201.md`. Los límites de extracción y pendientes del Word no se dan por resueltos con el deploy.

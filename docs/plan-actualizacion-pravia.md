# Actualización integral de PRAVIA OS — Fase 0

**Corte:** 2 de diciembre de 2026. **Base funcional auditada:** `625b4d2`.
**Fuente:** documento maestro PDF de 58 páginas y copia pegada por el usuario. Los 91 IDs formales coinciden y aparecen en el mismo orden. Las diferencias de extracción de texto observadas son principalmente espacios, cortes de URL y etiquetas de tablas. Esta matriz usa los IDs del **nuevo documento maestro**; no deben equipararse por número con los del [informe del Word anterior](PRAVIA_PENDIENTES_ISR_20261201.md).

Este corte no cambia la aplicación, no certifica el documento completo y no autoriza una publicación. **Brecha** significa diferencia concreta con el requisito; **parcial** indica una pieza existente o prueba acotada; **por verificar** indica falta de evidencia suficiente. La aceptación exige recorrido operativo, no solo código, pantallas o un proveedor simulado.

Cortes posteriores de Fase 1: [PF-01 / PF-07, cotejo con originales](PRAVIA_FASE_1_PF_01_PF_07_COTEJO.md), [PF-02, visor de PDF escaneados](PRAVIA_FASE_1_PF_02_VISOR_PDF.md), [PF-06 / PF-07, autoridad y vigencia](PRAVIA_FASE_1_PF_06_PF_07_IDENTIFICACIONES.md), [PF-07, vigencia de INE cotejada en fotos originales](PRAVIA_FASE_1_PF_07_VIGENCIA_COTEJADA.md), [PM-01, alta y persistencia de persona moral](PRAVIA_FASE_1_PM_01_PERSONA_MORAL.md), [PR-01 / PR-02, persistencia de borradores de Predios](PRAVIA_FASE_1_PR_01_PR_02_BORRADORES.md), [CO-01 / CO-02, cliente y simulación en Cotizaciones](PRAVIA_FASE_1_CO_01_CO_02_COTIZACION.md) y [CO-03, edición de actos en Cotizaciones](PRAVIA_FASE_1_CO_03_ACTOS.md). La matriz mantiene la evidencia del estado base.

## Arquitectura actual y decisiones transversales

**Corte posterior, 4 de diciembre:** [validación de 15 originales, procedencias PF-05, lote PF-09 e integraciones especiales](PRAVIA_VALIDACION_ORIGINALES_20261204.md). La prueba de los seis archivos juntos ya pasó en Chrome y en la base local. Para PF-02 y PR-01/02, los informes de Fase 1 enlazados arriba sustituyen el diagnóstico histórico de esta matriz.

- **Aplicación:** React/Vite/TypeScript en `frontend`; Express/TypeScript, Prisma y PostgreSQL en `backend`. Netlify sirve la web y enruta la API; Render ejecuta el backend. Las pruebas de esta fase no los modifican. El esquema y migraciones están bajo [Prisma](../backend/prisma/schema.prisma).
- **Fuente única:** `Compareciente`, `Predio`, `Expediente` y `Cotizacion` son maestros u operaciones diferentes. Las relaciones de acto/inmueble/persona no deben crear fichas duplicadas. Finanzas usa el [servicio del expediente](../backend/src/services/expedienteFinance.service.ts), la [pestaña](../frontend/src/features/cases/components/tabs/FinanceTab.tsx) y accesos al módulo central conservando el identificador de operación. Cumplimiento debe reutilizar las mismas obligaciones, adjuntos y acuses desde ambas entradas.
- **Documentos:** el [adaptador de almacenamiento](../backend/src/storage/storage.service.ts) distingue almacenamiento local de Supabase privado. `Documento` conserva bytes originales y checksum; los vínculos por módulo controlan vigencia y acceso. El [visor común](../frontend/src/components/documents/DocumentViewer.tsx) tiene PDF.js, paginación y zoom; la existencia de zoom no prueba la legibilidad de un original específico. Resolver referencias con el vínculo autorizado, no con una URL pública ni con una ruta de Storage expuesta.
- **IA y trabajos:** [Gateway](../backend/src/platform/aiGateway.service.ts), [lector de documentos](../backend/src/services/openaiDocument.service.ts), validación de evidencia y selector de modelo de revisión. La configuración de código admite primera lectura nano, revisión mini y esfuerzo documental configurable; no se presume la configuración productiva. Hay plazos por llamada, estado parcial, cola [reutilizable](../backend/src/platform/backgroundJobs.service.ts) e índice paginado para Predios, pero todavía no un trabajo persistente completo por documento/campo en todos los flujos. El modelo propone; el motor calcula y la persona autorizada confirma lo jurídico.
- **Plantillas:** [renderizador](../backend/src/services/operationalFormatRenderer.service.ts), catálogo `CatalogoArtefacto` / revisiones / reglas, [generación de proyectos](../backend/src/services/projectGeneration.service.ts) y `ProjectFactSnapshot`. Compartir resolución de datos y versionado, no mezclar los dos contratos: anexos rellenan espacios; Proyección adapta segmentos autorizados, revisa datos residuales y no sustituye cláusulas por iniciativa propia.

| Bloque | Decisión de diseño / control que debe probarse |
|---|---|
| 2.1 | Validar salida estructurada y evidencia antes de fusionar. Nunca decidir impuesto, obligación, riesgo definitivo ni excepción por respuesta del proveedor. |
| 2.2 | Reusar `ComparecienteDatoFuente` y `PredioDatoFuente`; extender contrato a PM, cotización e ISR. Referencia con documento/revisión, página o marcador real, fragmento, origen, confianza y confirmación. Un DOCX sin páginas estables no recibe una página inventada. |
| 2.3 | Vista previa sin escritura incidental; propuesta clara para vacíos, conflictos aislados en valores existentes; la operación explícita de aplicar decide con control de versión. Un dato validado jamás se sobreescribe automáticamente. Si se automatiza la aplicación al final de la primera carga, debe respetar ese mismo contrato y dejar auditoría. |
| 2.4 | Trabajo y avance persistente por tenant/documento/revisión/página; límite y reanudación. Reintento de pendientes conserva resultados y fuente; no repite cobros por acciones idempotentes. Usar corpus anonimizado para CI y originales solo en entorno autorizado. |
| 2.5 | Componente de documentos y contrato compartidos, con reglas separadas de cupo e historial. Huella por tenant, actualización atómica de la categoría, restauración explícita, archivos originales privados, miniaturas separadas, ningún reemplazo por nombre. |
| 2.6 | Catálogo con clave, procedencia, ámbito, publicación/vigencia y valor histórico preservado; separar selección sugerida de dato confirmado. No usar texto parecido como clave oficial. |
| 2.7 | Biblioteca indexa, una revisión humana promueve reglas versionadas y los motores consumen versiones activadas por fecha/territorio/supuesto. Reutilizar `CatalogoNormativaRevision`, reglas de Cumplimiento, vigencias de Biblioteca e insumos ISR; evitar un segundo motor que contradiga al vigente. |
| 2.8 | Separar formatos del sistema de plantillas privadas de la notaría. Configuración de logo, versión y contenido sin alterar el documento ya expedido. |
| 2.9 | Formato: asteriscos resaltados si falta dato, texto fijo intacto. Proyecto: edición localizada en runs, concordancias globales y observaciones jurídicas fuera del documento salvo faltantes. |
| 2.10 | Mostrar faltantes o discrepancias accionables; conservar códigos, trazas y tiempos técnicos en registros restringidos. |
| 2.11 | Capturar snapshot de datos, regla, plantilla y evidencias al emitir; revisión nueva no borra el historial ni modifica avisos presentados. |
| 2.12 | Migraciones expansivas y backfill dirigido, con pruebas sobre base vacía y actualizada, aislamiento y reversión compatible. No eliminar datos ni recrear actos. |

### Jerarquía vigente de Predios

La [política de fuentes](../backend/src/domain/propertyDocumentPolicy.ts) admite: ubicación descriptiva **antecedente → predial → CNA → avalúo**; dirección **predial → avalúo → CNA → antecedente**; clave catastral/cuenta **predial → avalúo → CNA**; folio y registro **CLG → antecedente**; superficies **predial → avalúo → antecedente**; local comercial **avalúo → predial → antecedente**; valor fiscal **predial**; avalúo **avalúo → preavalúo**. Descripción literal, régimen y linderos solo de antecedente; apodo y valor de operación manuales. Esto es prioridad de evidencia admisible, no garantía de que un documento contiene el valor ni de que el modelo lo encontró. Si el antecedente abarca varias unidades exige coincidencia acreditada de identificación, no cifras de la matriz.

## Matriz por ID

### Comparecientes PF — [consolidación](../backend/src/domain/partyDocumentPolicy.ts), [alta](../backend/src/services/comparecienteAltaSession.service.ts), [ficha](../frontend/src/features/comparecientes/ComparecienteWorkspace.tsx)

| ID | Evidencia actual y siguiente prueba de aceptación |
|---|---|
| PF-01 | Parcial. El caso simulado de apellido incompleto produce observación, no alias falso ni apellido inventado. Verificar lectura visual y MRZ, segundo apellido y nombre calculado en el lote completo. |
| PF-02 | **Brecha reproducida.** Los originales abren, cargan páginas y amplían el lienzo, pero el visor omite imágenes JBIG2 por no poder cargar su decodificador. La descarga conserva los bytes originales. Probar contenido pintado y ausencia de errores del decodificador, no solo el lienzo o el zoom. |
| PF-03 | [Anexo 3 original en Chrome](PRAVIA_FASE_1_PF_03_ANEXO_3.md): estado civil y correo rotulados, sin teléfono inventado. Quedan variantes y lotes degradados por validar. |
| PF-04 | [Fuente y página en Comparecientes](PRAVIA_FASE_1_PF_04_PROCEDENCIA.md), con prueba del correo original y persistencia sintética del alta de Anexo 3. Sigue pendiente la homologación transversal de 2.2. |
| PF-05 | [Orden confirmado, discrepancias y comprobación OCR del recibo original](PRAVIA_FASE_1_PF_05_TITULAR_DOMICILIO.md). Pruebas de procedencia, fuentes circulares y propuestas sin convertir un domicilio fiscal en particular validado. |
| PF-06 | Parcial. Se sugieren autoridad de INE y de pasaporte según país acreditado. Verificar etiqueta editable, sugerencia sin país bloqueada y tarjeta de residente antes de fijar regla. |
| PF-07 | Parcial. Convención desde intervalo rotulado en INE ya implementada; conservar prueba visual/MRZ, conflicto y año de registro no confundido. |
| PF-08 | Parcial. Categorías independientes e historial en maestro. Validar cupo en alta y maestro, confirmación y dos documentos del mismo tipo con nombres distintos. |
| PF-09 | [Criterio del lote verificado el 4 de diciembre](PRAVIA_VALIDACION_ORIGINALES_20261204.md): seis originales cargados juntos con nombres neutros; seis categorías correctas en el alta local, conservadas en PostgreSQL. |
| PF-10 | Parcial. Historial permite conservar originales; probar que reemplazar comprobante propone solo domicilio y no altera otros campos. |
| PF-11 | [Reintento del alta verificado localmente](PRAVIA_PF11_REINTENTO_DOCUMENTAL.md): la recarga recupera errores, archivos y propuestas; el reintento procesa la fuente pendiente y conserva la procedencia del dato ya leído. |
| PF-12 | Brecha. Homologar ocupación libre, actividad y giro contra catálogos oficiales separados, conservar clave y vigencia. |
| PF-13 | Por verificar. Mantener nacionalidad, situación migratoria y residencia fiscal separadas de extremo a extremo; no inferir residencia desde un permiso. |
| PF-14 | Parcial. Panel de cónyuge y relación existentes; verificar alta simple/vinculada, evidencia privada y consumo por formatos. |
| PF-15 | Parcial. Alta encola evento de listas; probar consulta con fuentes activas, generales desde ficha y reutilización de datos primero, no de anexos ajenos. |

### Comparecientes PM — [consolidación](../backend/src/domain/partyDocumentPolicy.ts), [servicio](../backend/src/services/compareciente.service.ts), [estructura](../frontend/src/features/comparecientes/components/OwnershipStructureEditor.tsx)

| ID | Evidencia actual y siguiente prueba de aceptación |
|---|---|
| PM-01 | Parcial. Alta, edición y recarga por servicio repetidas en PostgreSQL desechable; falta el ciclo en navegador con documentos societarios y extracción efectiva. |
| PM-02 | Parcial. El consolidador filtra perfiles PF y RFC personal, pero no prueba que cada fuente produzca razón social vigente, denominación anterior, constitución y contacto con fuente. Probar acta y protocolizaciones discrepantes y correo con distinto uso de mayúsculas. |
| PM-03 | Parcial. Campos heredados fuera de captura principal; auditar régimen cerrado, cláusula de admisión, catálogos y conservación de históricos. |
| PM-04 | Brecha. Probar cupo único de constitutiva, múltiples protocolizaciones y cambio confirmado de la marcada como última; no confundir protocolo/poder. |
| PM-05 | Parcial. Política y captura de domicilio fiscal/social separadas; cotejo contra originales societarios pendiente. |
| PM-06 | Parcial. Editor relacional; faltan prueba de alta pendiente y propuesta de cargos desde protocolo, validación de participaciones, procedencia y traslados entre grupos. |
| PM-07 | Parcial. Verificar cadena multinivel con ciclos, acumulación de rutas, participación indirecta y acceso a fichas según permisos. |
| PM-08 | Brecha. Generar generales y cadena de esta sociedad desde ficha y expediente, con plantilla de notaría o fallback de sistema versionado. |
| PM-09 | Parcial. Hay snapshots en Cumplimiento; exigir que avisos y formatos conservados no cambien tras nueva estructura societaria. |

### Predios — [servicio](../backend/src/services/predios.service.ts), [ficha](../frontend/src/features/properties/PropertyWorkspace.tsx)

| ID | Evidencia actual y siguiente prueba de aceptación |
|---|---|
| PR-01 | Parcial. PostgreSQL reabre y conserva un predio de prueba; no reproduce la ficha concreta que desapareció. Probar navegador, cerrar sesión/reabrir, comparar ID y actividad de guardado y comprobar búsqueda/permiso. |
| PR-02 | **Brecha reproducida.** Seleccionar archivos con formulario vacío no crea borrador: `create({pais:'México'})` arroja 400 `PREDIO_IDENTITY_REQUIRED` antes de abrir transacción. Borrador persistente independiente, adjuntar primero y promover al confirmar sin crear duplicados. |
| PR-03 | Parcial. Carga múltiple preparada e historial; falta clasificación sugerida/revisable por archivo y resolución de cupos al restaurar para Predios. |
| PR-04 | Parcial. Existe antecedente principal; nombrarlo inmediato, permitir varios antecedentes y probar precedencia en descripción. |
| PR-05 | Brecha. La UI preselecciona valores claros en vacíos, pero exige aplicar decisiones. Primera carga solo debe preguntar por diferencias con datos existentes, preservando selección de fuentes. |
| PR-06 | Parcial. CLG ya es fuente admisible y prioritaria en política. Probar carga/clasificación automática de un CLG real y desambiguar folios. |
| PR-07 | Parcial. Fuente de propuesta/indexación existente; comprobar ficha guardada, enlace a página, CP inexistente y sugerencia marcada. |
| PR-08 | Parcial. Hay validador de literalidad y cotejo de unidad; faltan regresiones con escrituras extensas, proindiviso y varios segmentos reales. |
| PR-09 | Parcial. PostgreSQL conserva folio de prueba, pero no demuestra lectura íntegra del CLG original en el mismo recorrido. |
| PR-10 | Verificado en la prueba de interfaz: «Régimen de propiedad» con explicación accesible; reabrir el registro conserva el valor histórico. No se modificó el esquema de Predios. |
| PR-11 | Parcial. Cero exige evidencia de no comercial; probar que desconocido o lectura truncada permanece pendiente. |
| PR-12 | Parcial. Valor de operación es manual y separado; conservarlo y no dejar que extracción/cotización lo sobreescriban. |
| PR-13 | Brecha. Generar CLG y ambos avisos desde Predios y Expediente utilizando formato privado según jurisdicción del acto. |
| PR-14 | Parcial. La integración comprobó vínculo a Expediente; cotejar reutilización posterior en cotización sin mutar el maestro. |

### Expedientes, Actos y jurisdicción — [formatos](../frontend/src/features/cases/components/tabs/TemplatesFormatsTab.tsx), [proyección](../backend/src/services/projectGeneration.service.ts), [actos](../backend/src/controllers/expedienteActos.controller.ts)

| ID | Evidencia actual y siguiente prueba de aceptación |
|---|---|
| EX-01 | Parcial. Mantener navegación y guardado existentes; regresión de pestañas y documento ISR antes de QAs por fase. |
| EX-02 | Por verificar. Simular actualización idempotente de actos con expedientes vinculados, sin reemplazar IDs ni historial. |
| EX-03 | Parcial. Agrupación y generación por grupo; falta inferencia institucional, catálogo completo de sujetos, estados firma y obligatorios con evidencia. |
| EX-04 | Parcial. Catálogo/reglas existentes; comprobar sugerencias confirmables y filtros combinados de rol, migración, acto e institución. |
| EX-05 | Brecha. Corregir maestro o solo formato mediante decisión explícita, con versión y relectura de snapshot histórico. |
| EX-06 | Brecha. Aplicabilidad integral por nacionalidad, migración y residencia; validar casos banco/forma real sin asumir residencia fiscal. |
| EX-07 | Brecha. Generales/ficha de ambos tipos desde la ficha, vigencia de reutilizables y anexos específicos que no se copian entre expedientes. |
| EX-08 | Parcial. Hay contexto documental, asignación de machote y generación; falta certificar concordancias, datos residuales, transcripción y XML/estilo del instrumento íntegro. |
| EX-09 | Parcial. Panel de observaciones; exhibir pruebas de valores, superficies, fundamento territorial, antecedente y concordancias sin exponer claves técnicas. |
| EX-10 | Parcial. Tabs de cuestionarios; pendiente validar mismo registro, impresión y evidencia firmada con CU-14/15. |
| AC-01 | Parcial. Clasificación existente; verificar supuesto federal vinculado y sugerencia revisable sin modificar el acto silenciosamente. |
| AC-02 | Por verificar. Mostrar nombre base y variante/estado separados en catálogos y selectores. |
| AC-03 | Parcial. Existe territorio en cotizaciones; probar aplicación coherente en seis consumidores y prevalencia correcta de estado/municipio. |
| AC-04 | Por verificar. Backfill no destructivo con fixture de acto histórico y expedientes dependientes, como EX-02. |

### Cotizaciones — [flujo](../backend/src/services/cotizacionWorkflow.service.ts), [presupuesto](../backend/src/services/quoteBudget.service.ts), [propuesta](../backend/src/services/quoteAIProposal.service.ts)

| ID | Evidencia actual y siguiente prueba de aceptación |
|---|---|
| CO-01 | Parcial. Cliente provisional y asociación al convertir ya previstos; verificar flujo libre y conversión con compareciente canónico. |
| CO-02 | Parcial. Componentes de simulación y persistencia de cuatro valores; probar con y sin predio, recarga y no escritura en ficha maestra. |
| CO-03 | Parcial. Selector y actos estructurados; cubrir reemplazo/quitar incluso con actos secundarios y dependencias, sin perder conceptos ajenos. |
| CO-04 | Parcial. Fuente jurídica y arancel separado; probar impuestos, derechos, tarifa proveedor y conceptos deduplicados sin usar importes históricos como ley. |
| CO-05 | Parcial. Extractor de presupuestos; requiere variedad de presupuestos originales desidentificados y comparación de conceptos/total sin importar fecha ni valor del acto. |
| CO-06 | Parcial. Probar diferencia de contrato entre copia literal y cálculo nuevo sobre valores nuevos, sin duplicados. |
| CO-07 | Parcial. Fundamento de propuesta; comprobar evidencia por concepto después de guardar y ausencia de falsa fundamentación. |
| CO-08 | Brecha. Verificar por municipio, estado, versión y ejercicio; quedan pendientes reglas completas de Bahía de Banderas, Compostela y Jalisco. |

### Cumplimiento — [motor](../backend/src/services/complianceLegalEngine.service.ts), [UI](../frontend/src/features/compliance/CompliancePage.tsx), [avisos](../backend/src/services/complianceH6.service.ts)

| ID | Evidencia actual y siguiente prueba de aceptación |
|---|---|
| CU-01 | Parcial. Clasificación, umbral y vinculación existen; validar supuestos, excepciones, identificación vs aviso y base aplicable por versión. |
| CU-02 | Parcial. Separar artículo indexado de regla aprobada; exhibir umbral, fuente, vigencia e insumos de cada determinación. |
| CU-03 | Parcial. Persistencia compartida del dominio; navegar por dos entradas y acreditar los mismos IDs para aviso, evaluación, evidencia y acuse. |
| CU-04 | Brecha. Mostrar obligaciones reales, documentación, acciones y faltantes útiles en lugar de contadores técnicos; probar operación con y sin aplicación. |
| CU-05 | Parcial. Requisitos versionados; añadir reglas internas sin eximir obligación legal y aprovechar originales ya vinculados. |
| CU-06 | Parcial. Diez XML verificados en PostgreSQL/Storage/XSD local. TXT completo y aceptación externa requieren evidencia independiente; no presentar en nombre del usuario. |
| CU-07 | Parcial. Modelo de canal y obligaciones; validar medio por supuesto/fecha y que otros medios no sustituyen ni duplican avisos. |
| CU-08 | Parcial. Existe revisión asistida; cotejar instrumento firmado vs expediente, discrepancia real, invalidez por cambios y ausencia de modificación automática. |
| CU-09 | Parcial. Objetivo societario/snapshot; probar beneficiario del acto no confundido con BC de un compareciente y control no solo porcentual. |
| CU-10 | Parcial. Diferenciar DOCX/PDF firmado y exponer vínculos canónicos en subcarpetas de Archivo PLD, sin duplicar bytes. |
| CU-11 | Parcial. Outbox y resultados; verificar fuentes y vigencia, homónimos, escalamiento y fallo parcial sin devolver falso negativo. No prometer acceso a PEP/UIF restringido. |
| CU-12 | Parcial. Existe PDF de consulta; validar folio, fuentes realmente consultadas/no disponibles, leyenda, identidad gráfica y reutilización del archivo. |
| CU-13 | Brecha. Formatos del sistema editables/versionados y constancias históricas intactas. |
| CU-14 | Parcial. Catálogo, respuestas y evaluación; probar prellenado, entrevista real, KYC/medidas reforzadas y no contestar verificaciones del abogado. |
| CU-15 | Parcial. Metodología y revisiones modeladas; probar decisión sustentada, expediente/fecha, política interna y revisión humana. |
| CU-16 | Parcial. Tablero y rutas existentes; falta operación de extremo a extremo sin salir de contexto ni duplicar registros. |
| CU-17 | Parcial. Fuentes 2027 publicadas; probar ambos perfiles, fechas de transición por disposición, avisos históricos y bloqueo antes de vigencia. |
| CU-18 | Abierto hasta alcanzar CU-01 a CU-17 evitando recaptura y sin confundir archivo generado con obligación cumplida. |

### ISR — [motor V3](../backend/src/domain/isrV3Engine.ts), [persistencia](../backend/src/services/isr.service.ts), [workspace](../frontend/src/features/isr/ISRWorkspacePage.tsx)

| ID | Evidencia actual y siguiente prueba de aceptación |
|---|---|
| ISR-01 | Parcial. Cinco modalidades y pruebas locales; conservar datos al alternar y separar enajenación/adquisición con recorrido UI. |
| ISR-02 | Parcial. Captura condicional y copia operativa; probar importes, moneda, territorio, pendientes y edición sin cambio al maestro. |
| ISR-03 | Parcial. Factores/integración fiscal existentes; validar serie por mes, vigencia, método alternativo completo y sin mezclar factores. |
| ISR-04 | Parcial. Deducciones y valor referido; falta el recorrido de varias mejoras, cadena gratuita y el 80 % aplicado una sola vez cuando procede. |
| ISR-05 | Parcial. Exención agraria/habitacional probada con fixtures; falta expedientes reales, venta parcial, excedente sustentado y componente IVA separado. |
| ISR-06 | Parcial. Copropiedad y residencia por persona; probar importes no proporcionales, PM/régimen especial y suma de porcentajes. |
| ISR-07 | Parcial. Alternativas de no residente con confirmación; cotejar evidencia, representante cuando corresponda y simulación sin estado definitivo. |
| ISR-08 | Parcial. Casos ordinarios y art. 200 con desglose; falta contraste con datos reales y aplicación territorial de entero/redondeos. |
| ISR-09 | Parcial. Caso adquisición por avalúo y límite estricto cubiertos; faltan modalidades gratuitas/excepciones con fuentes y vigencia. |
| ISR-10 | Parcial. Caso federal de mora y pago oportuno; faltan pagos parciales, reglas estatales y cambio de tasas entre ejercicios en la misma obligación. |
| ISR-11 | Parcial. Interpretación y hoja de trabajo existentes; completar expediente compartido, procedencia integral, borrador vs definitiva y acuse. |
| ISR-12 | Parcial. Tests numéricos locales existentes; falta la comparación con cinco operaciones reales anonimizadas y la calculadora notarial externa. |
| ISR-13 | Parcial. Fuentes 2026 identificadas en el [informe anterior](PRAVIA_PENDIENTES_ISR_20261201.md); falta habilitación versionada por ejercicio y verificación de cambios normativos. |

## Reproducciones y límites del corte

- **PR-01/02:** las dos integraciones dirigidas de Predios en PostgreSQL y disco locales pasan, incluido un reingreso al servicio con datos preservados. La prueba directa de alta vacía reproduce el 400 de PR-02. No hay evidencia suficiente para atribuir la ficha desaparecida al mismo fallo ni para afirmar que se borró.
- **PF-01/02:** reproducción con lectura simulada de un pasaporte incompleto más una CURP completa: queda el nombre acreditado, se genera una observación, no un alias falso. El [diagnóstico anterior](PRAVIA_DOCUMENT_EXTRACTION_REVIEW_20261201.md) sí cotejó con proveedor el segundo apellido en un lote de cinco originales, no certifica el lote completo de seis. Los tres PDF originales no tienen texto nativo y contienen respectivamente 12, 38 y 24 objetos JBIG2. En Chrome la ficha abrió los originales y recuperó 1, 2 y 1 páginas con zoom; SHA-256 de descarga idéntico. **Aun así el resultado visual no pasó**: en el mismo recorrido PDF.js informó `Ensure that the wasmUrl API parameter is provided`, intentó resolver `nulljbig2_nowasm_fallback.js` y omitió imágenes con `JBig2 failed to initialize`. [DocumentViewer](../frontend/src/components/documents/DocumentViewer.tsx) inicia PDF.js con solo `url`. La regresión de Fase 1 debe comprobar decodificador de la misma versión en desarrollo y compilado, render efectivo del contenido del escaneo y el original intacto.
- **PM-01/02:** pruebas unitarias del perfil MORAL y separación de domicilios pasaron. La base dedicada no estaba levantada; se creó una instancia temporal con copia del esquema local, solo estructura. Dos integraciones pasaron (cónyuge y alta/edición/recarga PM con domicilio social separado del fiscal). El lote societario exacto no acompaña al documento maestro, y no se sustituye por el de persona física. Se necesita para reproducir los errores de lectura de constitutiva/protocolizaciones/Anexo 4.
- **Regresiones corridas en este corte:** 226 pruebas backend dirigidas; 70 de frontend (Comparecientes, visor, cotización, formatos, proyección e ISR); 33 de frontend en un segundo grupo (Predios y simulación; cuatro de simulación comunes a ambos grupos); 2 integraciones de Predios, 2 de Comparecientes y 10 de PLD sin presentación. En Chrome pasaron 2 pruebas de OCR local con PDF rasterizado o fotos degradadas, guardado/recarga y verificación de original, más la inspección dirigida de los 3 PDF originales. El intento general de integración **no** está verde: las suites H* requieren destinos y confirmaciones locales propios; la base de release no tiene el seed de los dos conjuntos normativos exigido por el test genérico. No se eliminan esos controles ni se llama a producción para suplirlos.
- Los originales disponibles se conservan fuera de Git. No se reenviaron documentos personales a OpenAI; ni se ejecutaron cobros, timbrados, presentación de avisos, migraciones de aplicación o deploy en esta fase.

## Fuentes oficiales y dependencias

- [SAT: tabla de umbrales de identificación y aviso](https://sppld.sat.gob.mx/pld/interiores/umbrales.html), consultada el 02/12/2026. Es entrada para contraste de reglas, no una regla ya importada.
- [SAT: Fedatarios, instructivos y XSD](https://sppld.sat.gob.mx/pld/interiores/fedatarios.html), consultado el 02/12/2026; distingue formatos vigentes hasta 31/05/2027 y nuevas versiones a partir de 01/06/2027. [DOF: acuerdo 115/2026 y transitorios](https://dof.gob.mx/nota_detalle_popup.php?codigo=5795797). Verificar por disposición y no convertir una fecha general en activación masiva.
- [DOF: modificación del Anexo 9 RMF 2026](https://dof.gob.mx/nota_detalle_popup.php?codigo=5793859), consultada el 02/12/2026. Se conserva el cotejo anterior de Anexo 8, INPC, UDI y recargos, sin nuevos seeds en esta fase.
- Pendientes de cotejo antes de aprobar reglas: versión íntegra del manual TXT, catálogos homologados por canal, legislación local/municipal por ejercicio, fuentes de listas y condiciones de acceso, los expedientes reales anonimizados y calculadora de referencia. Los valores no verificados no se habilitan para resolver operaciones.

## Secuencia y barreras de avance

1. **Fase 1, urgentes:** PR-01/02, PF-01/02/06/07, PM-01 y CO-01/02/03. Empezar por las regresiones reproducibles PF-02 (recursos JBIG2) y PR-02 y cerrar persistencia PR-01; proteger concurrencia, acceso y vínculo con expediente. Para un borrador, usar estado separado o sesión dedicada y excluirlo de maestros seleccionables hasta su confirmación. No usar un apodo ficticio para saltar la validación.
2. **Fase 2, bases 2.1–2.12:** extender contratos de procedencia, reintento, catálogo y versiones verificadas. No duplicar reglas, documentos o maestros.
3. **Fase 3:** cerrar PF, PM y Predios con los contratos compartidos; PM-06/07/09 es insumo para CU-09 y formatos de titularidad.
4. **Fase 4:** conectar clasificación y territorio de actos a formatos y expediente conservando vínculos históricos.
5. **Fase 5:** Cumplimiento, avisos, firmas, listas, cuestionarios, riesgo y transitorios.
6. **Fase 6:** Proyección contextual y observaciones jurídicas.
7. **Fase 7:** cotizaciones sustentadas por reglas, copiar vs generar y varios presupuestos.
8. **Fase 8:** ISR completo con pruebas numéricas de resultados intermedios, fuentes y hojas; depende del motor de reglas de Fase 2.

Cada fase publica su evidencia en un commit o PR separado, con IDs, prueba correspondiente, fuentes, alcance y efecto migratorio. La regresión verde en el entorno correcto es condición de cierre: ROJO no se convierte en «pasó» cambiando aserciones o contabilizando omitidas. Para probar Fase 0, usar los lotes autorizados en una notaría de QA; intentar alta de predio sin dato identificador, abrir tres PDF desde Comparecientes y confirmar tamaño/legibilidad, guardar/recargar. No hacer estas reproducciones creando datos en la notaría productiva.

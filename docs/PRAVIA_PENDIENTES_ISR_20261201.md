# Contraste del Word de pendientes con producción y cambios locales

Fuente: documento entregado «ACTUALIZACION PRAVIA - PENDIENTES CON ISR-1.docx», leído incluyendo tablas y referencia visual. Los localizadores siguientes son párrafos del XML del Word (no números de página). Base del contraste inicial: `8517059`; reporte: `ba655e6`. Última publicación documentada: `e839e22`. Los correctivos locales se registran aparte.

SHA-256 del Word leído: `c98140b8cb8472ddf21f92094e6509eb4d44dfcefa275b9ff6b451852474623f`.

No se confunde existencia de código, prueba simulada, prueba local ni publicación con cumplimiento de la petición. Cada renglón exige su propia evidencia. Este documento es una cola de implementación, no una certificación.

El contraste contiene 126 requisitos: 108 del Word y 18 de peticiones previas del chat. No representa 126 requisitos completados.

Estados: PENDIENTE = no verificado en este corte; PARCIAL = existe soporte, pero faltan cambios o recorrido completo; EN CURSO = cambio local aún sin cerrar; VALIDADO LOCAL = requisito acotado probado en este lote, no desplegado. Ningún estado acredita por sí solo todos los puntos del Word.

## Persona física y documentación (párrafos 1–9, 1056–1124)

| ID | Petición y aceptación requerida | Estado verificado |
|---|---|---|
| PF01 | Nombre y dos apellidos completos del pasaporte, nombre calculado; no convertir una omisión en alias. Cotejar con los seis documentos de Santiago. | PARCIAL: alias falso corregido; extracción completa de originales pendiente |
| PF02 | Previsualizar pasaporte, CSF y acta sin degradación añadida; zoom, descarga y original con SHA idéntico. | PARCIAL |
| PF03 | Soltería desde generales; matrimonio y régimen con su fuente; campos no acreditados pendientes. | PARCIAL |
| PF04 | Correo y teléfono con documento y página visibles; variantes sólo de mayúsculas no son conflictos de correo. | PARCIAL: caso de correo y procedencia probado; recorrido de originales pendiente |
| PF05 | Domicilio particular del comprobante expresamente clasificado; fiscal de CSF, sin mezclarlos. | PARCIAL: política y conflictos validados; extracción integral del lote real pendiente |
| PF06 | Autoridad sugerida INE/pasaporte según tipo y país, diferenciada de transcripción. | PARCIAL |
| PF07 | Convención de fechas INE desde vigencia rotulada; no usar año de registro como expedición. | PARCIAL |
| PF08 | Carga múltiple y clasificación editable en cada documento; sugerencia automática revisable. | PARCIAL: edición posterior en maestro y alta; sugerencia automática pendiente |
| PF09 | INE, pasaporte y tarjeta de residente son categorías coexistentes. | VALIDADO LOCAL: API, navegador y PostgreSQL |
| PF10 | Sustitución por categoría, no nombre; conflicto explicado y confirmación explícita. | PARCIAL: maestro validado; conflicto entre temporales de alta pendiente |
| PF11 | Historial cerrado por defecto, envío manual y restauración con control de categoría ocupada; conservar originales. | VALIDADO LOCAL en ficha maestra: sustitución/restauración/cancelación y SHA |
| PF12 | Nuevo documento propone sólo cambios pertinentes; no sobreescribir datos confirmados. | PARCIAL |
| PF13 | Reintento sólo de documentos/campos incompletos, conservando primeras lecturas, contexto e idempotencia. | PENDIENTE |
| PF14 | Ocupación libre más catálogos oficiales de actividad/giro versionados; interpretación IA marcada como sugerida. | PENDIENTE |
| PF15 | Nacionalidad, condición migratoria y residencia fiscal separadas; no inferir residencia fiscal de tarjeta. | PENDIENTE |
| PF16 | Apartado plegable de cónyuge y su identificación, con relación canónica reutilizable. | VALIDADO LOCAL en ficha; consumo por formatos sigue en FO07 |

## Persona moral y estructura (914–921)

| ID | Petición y aceptación requerida | Estado verificado |
|---|---|---|
| PM01 | Alta y extracción con razón social/RFC actuales, constitución, contacto y procedencia, sin mezclar PF. | PENDIENTE |
| PM02 | Clasificar constitutiva única; protocolizaciones múltiples y última protocolización seleccionada; historial. | PENDIENTE |
| PM03 | Separar domicilio social/fiscal con fuentes correspondientes. | PARCIAL: captura y política de fuentes locales; falta cotejo con originales societarios y proveedor real |
| PM04 | Régimen societario seleccionable y cláusula de admisión/exclusión de extranjeros. | PENDIENTE |
| PM05 | Retirar de captura principal nombre comercial, duración, folio/fecha registral, estatus y objeto resumido, sin borrar historia. | VALIDADO LOCAL: desplegable de sólo lectura y sin reescritura al guardar |
| PM06 | Actividad y giro oficiales, igual criterio de sugerencia revisable. | PENDIENTE |
| PM07 | Accionistas, administradores, apoderados y comisarios vinculados a Comparecientes; buscar o crear sin duplicados. | PARCIAL |
| PM08 | Relaciones con cargo, participación y fechas; completar identificaciones después. | PARCIAL |
| PM09 | Cadena multinivel, participación indirecta, control no sólo porcentual; ciclos y ambigüedad visibles. | PARCIAL |
| PM10 | Propuesta de identificables revisable, sin excluir automáticamente administradores/apoderados. | PENDIENTE |
| PM11 | Ficha y documentos de generales/cadenas desde PF y PM, membrete y versiones. | PENDIENTE |
| PM12 | Snapshot de la estructura de la operación; cambios futuros no alteran expedientes históricos. | PARCIAL |

## Actos, Biblioteca y cumplimiento (11–910)

| ID | Petición y aceptación requerida | Estado verificado |
|---|---|---|
| CU01 | Clasificación jurídica del acto distinta de nombre, variante y jurisdicción; sugerencia IA confirmable. | PARCIAL |
| CU02 | Reglas federales precargadas para todos los supuestos notariales; condiciones/excepciones, fuente y vigencia. | PENDIENTE |
| CU03 | Distinguir identificación de aviso; base de umbral por mayor valor legalmente aplicable, UMA por fecha. | PENDIENTE |
| CU04 | Biblioteca → reglas revisadas/versionadas → motores deterministas; no interpretar ley cada ejecución. | PARCIAL: búsqueda y contexto de cotización verificados en PostgreSQL; falta catalogar reglas operativas |
| CU05 | Módulo principal y expediente operan los mismos avisos, documentos, evaluaciones y acuses. | PARCIAL |
| CU06 | Sustituir mensajes técnicos por obligaciones, disponibles, faltantes y siguientes acciones útiles. | PENDIENTE |
| CU07 | Requisitos legales base más adicionales internos por notaría, sin desactivar arbitrariamente obligación legal. | PENDIENTE |
| CU08 | Reutilizar documentos vigentes ya vinculados a partes/expediente sin recargar archivos. | PARCIAL |
| CU09 | Generación TXT DeclaraNOT de cinco familias y variantes, desde datos canónicos y catálogos oficiales. | PARCIAL: validadores y generadores locales; no se verificó aceptación en el portal ni se presentó nada |
| CU10 | Generación XML PLD por modalidad y XSD, sin recapturar datos ya confirmados. | PARCIAL: 10 modalidades verificadas en PostgreSQL, Storage local y XSD; faltan escenarios reales y fuentes para todas las obligaciones |
| CU11 | Lista de faltantes con acceso al origen; generación, presentación y acuse son estados distintos. | PARCIAL |
| CU12 | Canal legal aplicable, no dos avisos duplicados ni sustitución indebida entre canales. | PARCIAL |
| CU13 | Revisión integral contra instrumento firmado: pagos, precio, identidad, plazos, acumulación y discrepancias. | PARCIAL |
| CU14 | Cambios relevantes invalidan la revisión; IA sólo propone, no modifica cifras automáticamente. | PARCIAL |
| CU15 | BC del acto (sociedad/fideicomiso objetivo), estructura, documentos y snapshot histórico. | PARCIAL |
| CU16 | Word generado no acredita firma; PDF firmado queda vinculado y revisado como evidencia distinta. | PARCIAL |
| CU17 | Carpeta Archivo PLD en Documentos, con subcarpetas y vínculos sin copia del original. | PENDIENTE |
| CU18 | Consulta real OFAC/ONU y fuentes disponibles, actualización y errores honestos; no inventar acceso UIF/PEP. | PENDIENTE |
| CU19 | Consulta al alta PF/PM con datos suficientes, alias y desambiguación; homónimo/escalamiento humano auditado. | PARCIAL |
| CU20 | Reconsulta y vigencia; distinguir no consultado de sin coincidencias. | PARCIAL |
| CU21 | Constancia interna con folio, responsable, fecha/hora, versiones y fuentes realmente consultadas/no disponibles. | PARCIAL |
| CU22 | Formatos propios del sistema editables/versionados, identidad de notaría, históricos intactos. | PENDIENTE |
| CU23 | Cuestionario amplio KYC, evaluación del abogado y medidas reforzadas conectados, sin preguntas duplicadas. | PARCIAL |
| CU24 | Precargar generales; respuestas estructuradas, responsable y fecha real; impresión y PDF firmado. | PARCIAL |
| CU25 | No contestar por el abogado verificaciones personales; metodología de riesgo revisada, no opinión IA. | PARCIAL |
| CU26 | Operar desde Cumplimiento principal sin abandonar contexto para cada actividad. | PENDIENTE |
| CU27 | Versiones actuales y futuras PLD 2027, transitorios por obligación; pruebas futuras sin activación prematura. | PARCIAL |

## Predios (924–940)

| ID | Petición y aceptación requerida | Estado verificado |
|---|---|---|
| PR01 | Alta/carga sin bloquear por apodo, guardar y recuperar ficha al día siguiente. | PENDIENTE |
| PR02 | Carga múltiple, tipo seleccionable y clasificación sugerida/revisable después de cargar. | PENDIENTE |
| PR03 | Historial cerrado, envío/restauración manual, sustitución controlada y antecedentes coexistentes. | PARCIAL |
| PR04 | Identificar claramente antecedente inmediato de propiedad; CLG prioritario para registro/folio actual. | PARCIAL |
| PR05 | Autollenar borrador vacío sin aceptar campo por campo; conflictos con valores existentes sí requieren decisión. | PENDIENTE |
| PR06 | Fuente clicable por campo y sugerencia identificada; no inventar CP. | PARCIAL |
| PR07 | Descripción literal completa con proindiviso y todos los segmentos de linderos. | PARCIAL |
| PR08 | Componente comercial cero sólo con evidencia de no comercial, desconocido pendiente. | VALIDADO LOCAL en extracción con proveedor simulado; evidencia original no revalidada en este lote |
| PR09 | Tres formatos de notaría (CLG, primer/segundo aviso) desde Predio y Expediente según jurisdicción. | PENDIENTE |

## Expedientes, formatos y proyección (941–1263)

| ID | Petición y aceptación requerida | Estado verificado |
|---|---|---|
| EX01 | Actualizar clasificaciones de actos existentes sin borrar/recrear ni romper expedientes. | PENDIENTE |
| FO01 | Organización por titular y grupos notaría/banco/institución conforme a imagen del Word. | VALIDADO LOCAL en interfaz; inferencia institucional sigue en FO02 |
| FO02 | Inferir institución de fiduciario canónico; admitir escrow adicional sin compareciente ficticio. | PENDIENTE |
| FO03 | Reglas de formatos por acto, rol, PF/PM, migración, vigencia e institución, configuradas una vez. | PARCIAL |
| FO04 | Generar individual o grupo aplicable sin confundir opcional/obligatorio ni mezclar titulares. | PARCIAL: lote confirmado de compareciente/expediente probado con API simulada; faltan generación real y otros sujetos |
| FO05 | Sujetos expediente/inmueble para ficha, CLG, avisos y SRE; no asignarlos artificialmente a persona. | PARCIAL |
| FO06 | Corrección sólo en documento o en maestro por elección, con trazabilidad; no cambiar históricos. | PENDIENTE |
| FO07 | Generales desde Comparecientes; reutilizar datos/formatos vigentes, no anexos específicos de otra operación. | PENDIENTE |
| PY01 | Proyección IA contextual sobre documento completo, distinta del llenado rígido de anexos. | PENDIENTE |
| PY02 | Concordancias de género/número/representación en todo el instrumento, sin inferir sexo del nombre. | PENDIENTE |
| PY03 | Antecedentes, registro y descripción desde evidencia; fecha desconocida no conserva enero/año del machote. | PENDIENTE |
| PY04 | Conservar estructura/runs/estilo/membretes y transcripciones; cambios jurídicos sustanciales sólo observaciones. | PARCIAL |
| PY05 | Informe para abogado: contraprestación vs pagos, superficies y legislación de jurisdicción, no claves técnicas. | PENDIENTE |
| PY06 | Usar Biblioteca por jurisdicción/acto, procedencia verificable, no inventar artículos. | PARCIAL |
| EX02 | Conservar módulos aceptados (presupuesto, finanzas, archivo, seguimiento y acceso ISR) sin rediseño ajeno. | PENDIENTE |

## Cotizaciones y jurisdicción (1268–1501)

| ID | Petición y aceptación requerida | Estado verificado |
|---|---|---|
| CO01 | Cliente libre o existente; canónico obligatorio sólo al convertir en Expediente. | PARCIAL |
| CO02 | Valores editables como simulación, con/sin predio; no cambiar maestro. | PARCIAL |
| CO03 | Selección de actos muestra variante/estado; estado y municipio vinculantes, distintos de sede notarial. | PENDIENTE |
| CO04 | Reglas legales deterministas, versionadas, por Nayarit/Jalisco/federal/municipio. | PENDIENTE |
| CO05 | Honorarios por arancel, impuestos/derechos por ley, proveedores por tarifa; faltante aislado no bloquea demás. | PARCIAL: honorario territorial e importes pendientes probados; no se certifica todo el cálculo de impuestos, derechos y proveedores |
| CO06 | No duplicar honorarios por sinónimos ni copiar importes históricos como cálculo legal actual. | PENDIENTE |
| CO07 | Copiar ejemplo completo: excluir fecha, valor de operación y total de conceptos; reconciliar sumas y formatos variados. | PENDIENTE |
| CO08 | Separar copia literal de presupuesto de propuesta para operación nueva; fuente por concepto y edición manual. | PARCIAL |
| CO09 | Quitar/cambiar actos en Cotizaciones y Prospectos con permisos, sin perder otros datos. | PENDIENTE |

## ISR (1502–1830)

| ID | Petición y aceptación requerida | Estado verificado |
|---|---|---|
| IS01 | Cinco modalidades visibles como radios; adaptación móvil y captura condicional sin pérdida de datos. | VALIDADO LOCAL en Chrome a 320/390/1024/1440 px |
| IS02 | Descripción/documentos proponen; motor determinista calcula, manual e independiente sin alta de persona/predio. | PARCIAL |
| IS03 | Fechas/costos adquisición separados de precio/avalúo enajenación; vendedor no usa mayor valor automáticamente. | VALIDADO LOCAL para flujos de venta y sólo adquisición probados |
| IS04 | Método INPC con meses/fuentes, Anexo 9 por intervalo real sin límite 20, mejor opción de cálculos completos. | PARCIAL: comparación completa y confirmación; carga integral de series oficiales no certificada |
| IS05 | Depreciación 3% sólo construcción con piso 20%; mínimo 10% una vez; desglose documentado/20-80 subsidiario. | PARCIAL |
| IS06 | Deducciones/mejoras ilimitadas por fecha, titular, documento y componente; actualización y no duplicación. | PARCIAL |
| IS07 | Valor referido art.205 y 80% cuando proceda; herencia/donación con cadena costo-fecha del causante. | PARCIAL |
| IS08 | Ejidal/primera transmisión y casa habitación con evidencia/confirmación; UDI/3 años por persona. | VALIDADO LOCAL en los escenarios acreditados y no acreditados del Word, sin expediente auténtico |
| IS09 | Excedente usa área cubierta ×3 y valores documentados, no prorrateo automático por m²; comercial/IVA aparte. | PARCIAL: superficie y atribución con soporte en fecha común; combinaciones especiales pendientes |
| IS10 | Venta parcial distingue fracción/derechos/persona y no prorratea doble. | PARCIAL |
| IS11 | Partes simples sin RFC/CURP para calcular; grupo suma100%; costos/fechas/exenciones individuales. | PARCIAL |
| IS12 | PF/PM y residencia fiscal separadas de nacionalidad/migración; extranjero25/35 con condiciones, no5% duplicado. | PARCIAL: caso 5 compara ambas rutas para PF; no se extiende a regímenes no acreditados |
| IS13 | Mismo día y distinta fecha art.200: tasa efectiva conjunta, no dos tarifas ni antigüedad promedio. | PARCIAL: casos 2/3 y persistencia validados; pérdidas, mínimo vinculante y adquisiciones múltiples pendientes |
| IS14 | Adquisición >10% aplica20% a diferencia completa, exactamente10% no; gratuitas/extranjero/excepciones separados. | PARCIAL: caso oneroso y límite validados; donación/herencia/prescripción no certificados |
| IS15 | Recargos opcionales apagados, simulación separada con INPC y tasas oficiales por periodo; oportuno cero. | PARCIAL: oportuno y abonos oportunos validados; abonos tardíos y recargos estatales pendientes |
| IS16 | Registro único con/sin expediente, extracción con procedencia y reintento parcial. | PARCIAL |
| IS17 | Calcular vs hoja definitiva: identificación sólo para expedir, borrador con faltantes, acuse y versión/membrete. | PARCIAL |
| IS18 | Pruebas1–10 y límites: resultados intermedios/finales; dos copropietarios no son mitad del impuesto global. | PARCIAL: recorrido por los diez casos; caso 9 tiene controles aislados y faltan mejoras/avalúo referido integrados en V3 |
| IS19 | Normas/tarifas/INPC/UDI precargadas verificadas; snapshots no cambian con reformas. | PARCIAL |
| IS20 | Cinco casos reales anonimizados y calculadora notarial externa con acceso aportado, comparación documentada. | PENDIENTE EXTERNO |

## Peticiones previas del chat que deben conservarse en la regresión

El Word no sustituye estos requisitos. El despliegue anterior no acredita que estén todos correctos en este corte. Se mantienen expresamente en la lista, sin afirmar una revalidación que todavía no se hizo.

| ID | Petición anterior y contraste | Estado de este corte |
|---|---|---|
| CH01 | Factura final emitida por API Facturama sandbox, no prefactura local; XML/PDF y UUID reales del PAC de pruebas. | PENDIENTE de revalidación; el bloqueo del emisor del reporte anterior no queda resuelto por este lote |
| CH02 | Datos fiscales aportados de PRAVIA, razón social/RFC/logo y presentación; no sustituirlos por emisor genérico ni presentar 601 de prueba como régimen real. | PENDIENTE |
| CH03 | CSD/certificado/llave correctos, configuración segura del PAC, errores accionables; no confundir FIEL con CSD ni guardar secretos en Git. | PENDIENTE de validación funcional; secretos no modificados |
| CH04 | Crear/renombrar/cambiar/borrar varios chats; respuestas o adjuntos tardíos no contaminan otra conversación. | PENDIENTE de recorrido específico actual |
| CH05 | Error/reintento del búho conserva mensajes, archivos y contexto; reiniciar no borra el chat. | PENDIENTE |
| CH06 | Adjuntos PDF, DOCX y fotos comunes JPG/PNG/HEIC; arrastrar/soltar; al enviar pasan al mensaje y se limpia sólo la cola de envío. | PENDIENTE de recorrido del chat actual |
| CH07 | Extracción desde fotos reales/escaneos/Word/texto compartida por chat, PF/PM, Predios y otros consumidores, sin dar por leídas fuentes omitidas. | PARCIAL: correcciones y diagnósticos PF de este lote; proveedor completo y otros consumidores pendientes |
| CH08 | Frases humanas para acciones autorizadas; no responder temas ajenos ni ejecutar instrucciones incrustadas en documentos o elevar privilegios. | PENDIENTE de batería conversacional actual |
| CH09 | Acciones del búho usan servicios canónicos, permisos/tenant/confirmación; botón Ver llega al objeto/sección cambiados; deshacer no borra datos posteriores ni mueve dinero sin controles. | PENDIENTE |
| CH10 | Lista inicial de pendientes del búho ocultable/descartable por usuario, sin borrar obligaciones reales. | PENDIENTE |
| CH11 | Agenda: punto amarillo encima del número del día con evento vigente visible al usuario; privacidad/organización, zona horaria y desaparición al vencer. | VALIDADO LOCAL: Chrome con respuestas controladas y pruebas del filtro en API. Sin prueba de creación en producción |
| CH12 | Navegación fluida, márgenes y tamaños legibles/coherentes; alineación escritura/folios, filtros Cumplimiento y pantallas pequeñas. | PARCIAL: diálogo nuevo inspeccionado móvil; módulos completos pendientes |
| CH13 | Biblioteca permite cargar en sus secciones y alimenta búsqueda/contexto del búho, cotizaciones y proyección; jurisdicción y fuente verificadas, no sólo almacenar adjuntos. | Véase CU04/PY06/CO04; PENDIENTE integral |
| CH14 | Proyección interpreta peticiones específicas del usuario, estados de carga y documento completo; conserva estilo/transcripciones y no recicla cláusulas incompatibles. | Véase PY01–PY06; PENDIENTE integral |
| CH15 | Formatos por compareciente/expediente e institución bancaria, información real y sujetos correctos, individual y por grupo. | Véase FO01–FO07; PENDIENTE integral |
| CH16 | Guardar/recargar, concurrencia, idempotencia, rollback, permisos y aislamiento entre notarias en todos los cambios. | PARCIAL: pruebas del ciclo documental y nuevo ISR; faltan demás módulos |
| CH17 | Usar los archivos reales aportados, incluidas fotos de INE/recibo y documentación de Predios, además de sintéticos. | PARCIAL: seis originales y dos fotos usados; batería Predios y visión completa pendiente |
| CH18 | Al cierre aprobado, todos los cambios pertinentes a main y versión coordinada Render/Netlify con comprobación productiva; no confundir compilación con publicación. | NO EJECUTADO para este lote; el despliegue anterior permanece separado |

### Diez controles por requisito

1. Releer documento completo antes de modificar conexiones compartidas.
2. Prueba que reproduzca el fallo.
3. Implementación completa backend/cliente/persistencia.
4. Prueba focalizada y errores.
5. Integración PostgreSQL/Storage.
6. Originales de prueba autorizados, sin enviarlos a proveedores por defecto.
7. Interfaz real y recarga.
8. Aislamiento/permisos/idempotencia/históricos.
9. Regresión de módulos vecinos.
10. Contraste final contra cada ID y contra el Word completo. Sólo entonces evaluar publicación; no se publica este lote por la autorización del despliegue anterior.

## Cambios realizados y evidencia del lote local

- PF01/PF05: pruebas rojas antes del cambio para domicilio expresamente clasificado y omisión de apellido. Una lectura de nombre incompleto no se convierte en alias; no se inventa el apellido. El comprobante seleccionado por el usuario tiene prioridad para el particular, pero un titular distinto se advierte y mantiene confianza dudosa; el fiscal conserva la CSF. Dos comprobantes contradictorios no se mezclan.
- PF07: vigencia INE rotulada permite la convención enero/31 de diciembre; un año de registro no sirve. Intervalos contradictorios y una fecha completa de expedición no se sustituyen por un año inferido. Se conserva fuente y nota de convención.
- PF08–PF11: subcategorías existentes de la relación documental permiten distinguir INE, pasaporte y residencia sin migración destructiva ni renombrar blobs. Categorías simples requieren sustituto explícito; reformas, poderes y asambleas admiten varios. Reclasificar y restaurar usan el mismo bloqueo PostgreSQL que cargar, con tenant, auditoría y revisión de categoría ocupada. Alta asistida conserva el subtipo al integrar; sus documentos pueden reclasificarse tras cargarlos. El historial de ficha permanece plegado.
- ISR: revisión de cálculo `2026-12-01.1`. Fechas distintas usan ganancias/antigüedades por componente y una tarifa sobre base conjunta (RLISR 200). Las participaciones se validan por componente; no se suman como si fueran adquisiciones de propiedad distintas ni se prorratea dos veces. Deducciones comunes se distribuyen por precio. Se mantienen pendientes pérdidas sin tratamiento verificado, exención sin asignación documentada, mínimo vinculante sin distribución verificada y capas ambiguas.
- IS12/IS14: adquirente PF residente fiscal en el extranjero usa parámetro verificado LISR160, no tasa mexicana de adquisición. Se exige avalúo de autoridad y fuente para el supuesto gravado. Residencia desconocida no se deduce de nacionalidad o migración. PM extranjera no hereda automáticamente el tratamiento mexicano. No se agrega otro 5% estatal.
- Extracción compartida: un documento que requiere el perfil externo pero queda excluido por modo local aparece como error pendiente por archivo. Se mantienen los campos locales obtenidos; no se presenta el lote como extracción completa.
- PM01 (parcial): tipo de persona no se rellena con FÍSICA por defecto cuando no se pudo determinar. Un lote con sociedad y representante no escoge arbitrariamente el primer tipo detectado: conserva la captura humana y advierte discrepancia. Contrato de respuesta admite `null`; pruebas simuladas del Gateway, no certificación del proveedor.

### Validación efectuada

1. Backend: última regresión completa, 263 archivos, 3.067 pruebas aprobadas y 7 omitidas por sus condiciones. Repeticiones completas anteriores: 3.045 y 3.064 aprobadas mientras se agregaban correcciones. Las omisiones no se cuentan como aprobadas.
2. Frontend: última regresión completa de 80 archivos y 645 pruebas aprobadas, incluida la evidencia del adquirente extranjero. Regresión anterior: 644 aprobadas. Compilación y chequeo TypeScript ejecutados.
3. Navegador real + API real + PostgreSQL/local Storage: `frontend/e2e/word-pendientes-document-lifecycle-local.spec.ts`, cuatro ejecuciones aprobadas, las últimas con INE/pasaporte/residencia coexistentes. Archivos con igual nombre, sustitución explícita, cancelar restauración, restaurar, recargar, historial cerrado, auditoría y descarga con SHA idéntico. Última ejecución también comprueba 403/404 y ausencia de escritura para Consulta y Dirección de otro tenant. Diálogo inspeccionado a 390 px, sin desbordamiento.
4. Navegador real + API real + PostgreSQL: `frontend/e2e/word-pendientes-isr-local.spec.ts`, dos ejecuciones. Guardar y recuperar ambos componentes/fechas; resultado del caso 3; repetición idempotente; snapshot conservado al modificar después el borrador. Sólo base local aislada, con datos sintéticos y referencias de prueba explícitas.
5. Casos numéricos Word: caso 2 (misma fecha) = 92.421,15; caso 3 (fechas distintas) = 136.566,60, estatal 63.290,00 y federal 73.276,60. Factores oficiales 1,53/1,22 y depreciación se prueban desde costos históricos, no sólo importando el total ajustado.
6. Originales autorizados: se leyeron los seis archivos de Santiago en modo local sin llamadas externas; buffers originales intactos. Ese recorrido sólo produjo una parte de los campos y **NO acredita extracción integral con IA ni PF01 completo**. El modo local no equivale a visión completa ni a una prueba real del proveedor. No se subieron estos datos a Git.
7. Las dos fotos originales de INE también se probaron localmente. **Falló la recuperación de las fechas en esa foto**: el OCR reconoce el tipo de credencial pero no obtiene una vigencia legible. La prueba del parser de fechas sí pasa, pero no sustituye esa lectura óptica fallida. PF07 sigue parcial hasta comprobar el recorrido de visión completo con esas fotos; no se completan fechas por adivinación.
8. Repetición posterior de los seis originales: se informan explícitamente tres fuentes pendientes por modo local, en vez de aparentar éxito del lote. No hubo llamadas externas y las huellas de los buffers originales se conservaron. Esto valida el aviso de parcialidad, no completa la extracción.

### Revalidación posterior con proveedor real y 12 originales

Los puntos 6–8 anteriores describen el ensayo local previo, no el resultado posterior. En el siguiente lote autorizado se revisaron 8 PDF, un Word y 3 fotos, y se hicieron llamadas reales al proveedor desde el Gateway con base y wallet sintéticas aisladas. La última extracción del lote de cinco documentos de Santiago y de las dos caras de la INE terminó sin errores de lectura. Se comprobaron nombres completos, domicilios separados y convención de fechas INE desde vigencia; no se inventaron identificadores dudosos. La prueba negativa con identidades distintas bloquea el autollenado. No se ha cerrado PF01 completo con pasaporte ni se han resuelto todas las superficies/claves de Predios.

Se corrigió la ruta de escalamiento para que el perfil aprobado realmente pueda seleccionar mini; revisión medium acotada, contraste independiente de fotos/escaneos, validación de teléfono incompleto/celdas vacías, periodo fiscal más reciente del predial y exclusión de campos/linderos de fuentes no acreditantes. El avalúo ya no propone superficies generales como áreas de la unidad ni cifras incompatibles con su evidencia literal. Una revisión fallida aparece como parcial por archivo y conserva la primera propuesta dudosa. Backend posterior final: 265 archivos, 3.090 aprobadas, 7 omitidas; frontend completo repetido: 80 archivos, 645 aprobadas. Migración de ruta probada con rollback local, no aplicada en producción. Detalle y límites: `docs/PRAVIA_DOCUMENT_EXTRACTION_REVIEW_20261201.md`. Los originales y resultados personales no se agregan al repositorio.

### Correctivo local posterior: Agenda, formatos y cónyuge

- Agenda calcula los límites de consulta en la zona configurada por la notaría. Incluye eventos sin fin cuyo intervalo por defecto cruza medianoche y permite reintentar la consulta de puntos sin recargar la página. La consulta de marcadores en Safari productivo respondió correctamente al recargar; la causa del aviso intermitente anterior no se confirmó.
- Las plantillas se agrupan por identidad canónica, no por nombre, y por institución de la misma notaría. Cada formulario materializado conserva su sujeto. La interfaz pide confirmación por grupo, usa las fuentes y versión que devuelve el servidor y conserva los borradores confirmados al fallar un paso posterior. No descarga, valida ni regenera automáticamente documentos ya vinculados.
- El apartado plegable de cónyuge enlaza fichas físicas existentes desde cualquiera de las dos, no cambia el estado civil ni el régimen y sólo muestra la identificación con permiso documental. Retirar conserva ambas fichas y registra auditoría. La información del vínculo todavía no se integra en la generación de generales ni en la cadena de titularidad.
- Pruebas de esta revisión: 24 frontend focalizadas; una integración PostgreSQL aislada para concurrencia, aislamiento, auditoría y retirada del vínculo; Chrome local a 320, 390, 1024 y 1440 px con respuestas controladas de Agenda; regresión backend de 265 archivos, 3.091 aprobadas y 7 omitidas. Sin cambios en producción ni llamadas al PAC o a un proveedor de IA en este correctivo.

### Correctivo local: ISR, persona moral y Predios

- ISR: revisión `2026-12-01.2`. Hay cinco opciones de cálculo con captura contextual que conserva datos al cambiar de modalidad. En sólo adquisición no se pide ni calcula la parte del vendedor; caso del Word: precio 1.000.000, avalúo 1.200.000 y provisional 40.000. Se probó el límite exacto del 10%. El resultado guardado conserva la ruta aunque se edite después el borrador.
- El excedente calcula superficie (900 − 3 × 200 = 300 m² en la prueba), pero no inventa la atribución fiscal: exige soporte vinculado, valor y costos atribuibles, y confirmación. «Mejor opción» compara dos cálculos íntegros por vendedor; exige confirmado y vuelve a pendiente si cambia un importe o referencia. El simulador de recargos devuelve cero en pago oportuno y separa impuesto original, abonos oportunos y saldo; no registra pagos ni toca el cálculo original.
- Persona moral: los seis campos anteriores quedan en un desplegable de sólo lectura y no se envían al guardar otros datos. Social y fiscal se capturan por separado. La CSF aporta el fiscal y el comprobante aporta el social; si no existe comprobante separado, el uso social de la CSF queda como sugerencia por verificar. No se asigna a la sociedad un RFC físico ni se copia su CSF al domicilio fiscal de la sociedad. Sin originales societarios en esta prueba, no se acredita la lectura real del proveedor.
- PostgreSQL local aislado: dos pruebas para cónyuge y domicilio societario, incluido alta con ambos domicilios, rechazo a otra notaría, edición independiente, relectura y conservación del nombre comercial. ISR contó además con una integración independiente de adquisición, auditoría e idempotencia. Sin acceso a bases productivas.
- Predios: el extractor no propone cero comercial por ausencia, por la mención genérica de uso habitacional, por un número ajeno ni por superficies comunes. Acepta cero sólo con respaldo literal de la unidad y no convierte una alberca en local comercial. 55 pruebas focalizadas aprobadas, incluida la respuesta simulada del proveedor; una omitida por su configuración.
- Regresión completa posterior al correctivo: backend, 265 archivos con 3.107 aprobadas y 7 omitidas por sus condiciones; frontend, 81 archivos con 654 aprobadas. También pasaron 411 pruebas focalizadas del backend de ISR y Comparecientes, 62 focalizadas del frontend y ambas compilaciones finales. Las dos corridas globales simultáneas con tiempos de espera se detuvieron y no se cuentan como aprobadas.

### Revalidación de pruebas omitidas y cotejo ISR con el Word

Se activaron las siete pruebas antes omitidas: conversión Word → PDF y permanencia de datos/paginación (cinco), HEIC físico → JPEG para lectura y conservación del original (dos). El HEIC se produjo a partir de un icono del repositorio, sin información personal. El conversor fue el LibreOffice empaquetado. No se timbró ni se conectó un PAC.

| Caso de ISR del Word | Cotejo reproducible | Límite |
|---|---|---|
| 1. Sólo terreno | Factor 1,04 → costo actualizado $2.116,04; INPC 140,012 → 147,026 → $2.136,38. Ambos: mínimo $74.613,00, ganancia $671.517,00, provisional $126.288,13, estatal $33.575,85, federal $92.712,28. | INPC de esos dos meses, no carga íntegra del catálogo. |
| 2. Misma fecha | Costos $612.000,00 y $642.600,00; base anual $124.540,00; provisional $92.421,15; enteros $62.270,00 / $30.151,15. | Ejercicio del Word. |
| 3. Fechas distintas | Costos $612.000,00 / $622.200,00; ganancias $388.000,00 / $877.800,00; base $214.360,00, impuesto de la base $23.127,205680; provisional $136.566,60. | Combina tasa efectiva; pérdidas con fechas distintas requieren tratamiento adicional. |
| 4. Sólo adquisición | $40.000,00 de provisional sobre $200.000,00; exactamente 10 % no lo activa; sin tarifa de venta en la integración. | No abarca donación, herencia ni prescripción. |
| 5. Residencia extranjera | $500.000,00 sobre bruto y $280.000,00 sobre ganancia; diferencia $220.000,00 al confirmar requisitos. La tarjeta y la hoja muestran ambas; no hay otro 5 %. | No se presume la opción de ganancia. |
| 6. Excedente | 900−600=300 m²; precio imputado por evidencia $600.000,00, costo histórico $200.000,00 × 1,04 = $208.000,00; ganancia $392.000,00, ISR $61.071,11 y estatal/federal $19.600,00 / $41.471,11. | La captura del costo actualizado individual es explícita; no se deduce por superficie. Falta expediente real. |
| 7. Copropiedad | Ganancia $335.758,50 e ISR $49.057,93 por persona; no divide el impuesto global. | Los costos históricos de los dos titulares suman exactamente $2.034,65. |
| 8. Exenciones | Tres estados agrarios: acreditada, pendiente y no acreditada (recalcula ordinario). Documentos activos, titularidad, primera transmisión, fedatario y ley agraria; cambio de fecha/identidad/participación obliga a reconfirmar. Casa habitación parcial y total también tiene pruebas. | Sin originales agrarios ni certificación notarial externa. |
| 9. Mejoras / venta parcial / comercial | Pruebas aisladas de depreciación y piso, tasa IVA sólo en base gravada, asignación individual sin duplicar, importe referido y rechazo de fechas inexistentes. | No hay un recorrido integral en V3 para avalúo referido al 80 % y varias mejoras fechadas. |
| 10. Recargos y errores | Con INPC 146,075/147,026 y tasa mensual federal de 2,07 %, ejemplo de $1.000,00: actualización $6,50, recargos $20,83, total $1.027,33. Oportuno: cero accesorios. | Abonos después de vencer y recargos estatales siguen fuera de este cotejo. |

Referencias primarias: [Anexo 8 RMF 2026](https://www.sat.gob.mx/minisitio/NormatividadRMFyRGCE/documentos2026/rmf/anexos/Anexo-8-RMF-2026_DOF-28122025.pdf#page=4), [Anexo 9 RMF 2026](https://dof.gob.mx/nota_detalle_popup.php?codigo=5793859), [INPC mayo 2025](https://dof.gob.mx/nota_detalle.php?codigo=5759647&fecha=10/06/2025), [INPC octubre 2026](https://www.inegi.org.mx/contenidos/saladeprensa/boletines/2026/inpc/inpc_2q2026_11.pdf#page=1), [UDI diaria noviembre 2026](https://dof.gob.mx/indicadores_detalle.php?cod_tipo_indicador=159&dfecha=01%2F11%2F2026&hfecha=30%2F11%2F2026), [LISR 93](https://wwwmat.sat.gob.mx/articulo/15199/articulo-93) y [recargos por mora, RMF 2026](https://www.sat.gob.mx/minisitio/NormatividadRMFyRGCE/documentos2026/rmf/rmf/RMF_2026-DOF-28122025.pdf#page=39).

Integración adicional: 14 pruebas de PLD (diez modalidades), Proyección, formato institucional y Predios con PostgreSQL y Storage; 15 de Biblioteca (lectura, vigencia y aislamiento), Cotizaciones (artículo verificado, exclusión del pendiente, fundamento territorial, no inventar tributos, aplicación concurrente) y Formatos manuales; 3 de snapshots ISR, ficha de comparecientes y vínculo de cónyuge. Chrome local comprobó Agenda e ISR, incluido el cambio de ancho a móvil y el bloqueo agrario sin evidencias. No hubo escritura en producción, presentación fiscal ni llamadas al proveedor de IA en estas integraciones.

Regresiones completas con los prerrequisitos habilitados: backend, 265 archivos y 3.122 aprobadas sin omitidas; frontend, 82 archivos y 655 aprobadas sin omitidas. Ambas compilaciones finales y `git diff --check` pasaron. Aritmética independiente con `Decimal` (sin ejecutar el motor) cotejó los casos 1, 2, 3, 6, 7 y el ejemplo federal del 10. Esto no sustituye el cotejo con las cinco operaciones reales anonimizadas y la calculadora notarial de referencia que pide el párrafo 1057. El Word identifica que se requiere ese acceso, pero no identifica el sistema ni aporta sus salidas.

### Cierre no alcanzado

No está terminado el Word. Continúan pendientes las filas no cerradas, en particular instrumentos y estructuras de persona moral, reintento incremental completo, nutrición legal/reglas y todos los supuestos PLD/DeclaraNOT, las reglas y generación integral de formatos, proyección, reglas completas de cotizaciones y supuestos especiales de ISR. Los cinco casos anonimizados con calculadora notarial externa siguen requiriendo ese insumo/acceso. No se ha certificado ni desplegado este lote a producción, ni se afirma que la facturación PAC esté resuelta por estas pruebas.

### Publicación del lote anterior por orden expresa

El usuario ordenó publicar el lote anterior. Código funcional `e839e22` en `main`, backend Render y frontend Netlify verificados activos, migración de ruta aplicada y cinco jobs CI aprobados. Esa publicación precede al correctivo de Agenda, formatos y cónyuge descrito arriba. Evidencia: `PRAVIA_PUBLICATION_DOCUMENT_REVIEW_20261201.md`. No se certifica timbrado PAC real ni se afirman pruebas productivas de los supuestos pendientes.

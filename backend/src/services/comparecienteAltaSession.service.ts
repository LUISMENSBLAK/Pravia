import {holdCorporateState} from '../domain/corporatePageReview';
import crypto from 'crypto';
import { selectedPartyOption, admissionClause } from '../domain/partyEconomicCatalog';
import path from 'path';
import { Prisma, TipoDocumentoCompareciente } from '@prisma/client';
import { prisma } from '../config/prisma';
import { uploadFile, deleteFile, downloadFile } from './supabase.service';
import {
  extraerMultiplesDocumentos,
  missingApplicableComparecienteFields,
  extraerFolioIneMrz,
  autoridadPorTipoDocumento,
  DocumentExtractionResult,
  DocumentoParaExtraccion
} from './openaiDocument.service';
import { validateCurp, validateOptionalDate, validateRfc } from '../domain/mexicanIdentity';
import { consolidateExtractedFields } from '../domain/documentExtraction';
import { consolidatePartyDocuments, documentedPartyName, partyDocumentSources, resolvePartyAddresses } from '../domain/partyDocumentPolicy';
import { generatedOriginNotice, independentPartyEvidence } from './partyDocumentIndependence';
import { classifyPartyDocument, occupiedPartyDocumentError, partyClassificationPlan, partyDocumentSingleSlot } from '../domain/partyDocumentClassification';
import { cotejarIneCurp } from '../domain/ineCurpCotejo';
import { detectPartyUpload } from './partyUploadClassification';
import { EXTRACTION_CHECKPOINT_KEY, privateCheckpoint, loadPartyCheckpoint, combinePartyCheckpoint, makePartyCheckpoint } from './partyExtractionCheckpoint';
import { PlatformDomainError } from '../platform/platform.errors';
import { requireActorContext } from '../auth/actorContext';
import { enqueueComparecienteCreatedTx } from './complianceScreening.service';
import { assertDocumentarySourceScope, DocumentarySourceError, verifyDocumentaryBytes } from '../domain/documentarySource';

const EXPIRATION_HOURS = parseInt(process.env.COMPARECIENTE_ALTA_EXPIRATION_HOURS || '24', 10);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function normalizeCorrelationId(value?: string | null): string {
  return value && UUID_PATTERN.test(value) ? value : crypto.randomUUID();
}

/**
 * Normaliza cualquier variante de sexo al valor exacto del enum Sexo de Prisma.
 * Acepta: H, HOMBRE, MASCULINO, M, MALE → MASCULINO
 *         M (sin ambigüedad por fallback), MUJER, FEMENINO, F, FEMALE → FEMENINO
 *         O, OTRO, OTHER, INDETERMINADO, NB, NO_BINARIO → OTRO
 * Si no se puede determinar, devuelve null (nunca envía un valor inválido a Prisma).
 */
function normalizarSexo(valor?: string | null): 'MASCULINO' | 'FEMENINO' | 'OTRO' | null {
  if (!valor) return null;
  const v = valor.trim().toUpperCase();

  // Masculino
  if (['MASCULINO', 'HOMBRE', 'MALE', 'H', 'M'].includes(v)) return 'MASCULINO';

  // Femenino — 'F' y 'MUJER' etc.
  if (['FEMENINO', 'MUJER', 'FEMALE', 'F'].includes(v)) return 'FEMENINO';

  // Otro
  if (['OTRO', 'OTHER', 'O', 'INDETERMINADO', 'NB', 'NO_BINARIO', 'NO BINARIO'].includes(v)) return 'OTRO';

  // No reconocido → null
  return null;
}

export class ComparecienteAltaSessionService {
  /**
   * Inicia o recupera una sesión de alta con idempotencia
   */
  static async iniciarOSentarseSesion(params: {
    usuario_id: string;
    tipo_persona?: 'FISICA' | 'MORAL';
    idempotency_key?: string;
    origen_expediente_id?: string;
    correlation_id?: string;
  }) {
    const { usuario_id, tipo_persona, idempotency_key, origen_expediente_id, correlation_id } = params;

    // Use findFirst so the canonical tenant-scoping middleware can append the
    // organization-membership predicate without producing an invalid
    // UserWhereUniqueInput.
    const userExists = await prisma.user.findFirst({ where: { id: usuario_id } });
    if (!userExists?.activo) throw new Error('La sesión no corresponde a un usuario activo.');
    const finalUsuarioId = usuario_id;

    if (idempotency_key) {
      // La unicidad real es un índice parcial (solo filas no archivadas), que
      // Prisma no puede representar como un selector compuesto findUnique.
      const sesionExistente = await prisma.comparecienteAltaSession.findFirst({
        where: {
          usuario_id: finalUsuarioId,
          idempotency_key,
          archived_at: null
        },
        include: {
          cargasTemporales: {
            where: { archived_at: null }
          }
        }
      });

      if (sesionExistente) {
        if (sesionExistente.expires_at < new Date() || sesionExistente.estatus === 'EXPIRADO') {
          await prisma.comparecienteAltaSession.update({
            where: { id: sesionExistente.id },
            data: { estatus: 'EXPIRADO' }
          });
        } else {
          await prisma.comparecienteAltaSession.update({
            where: { id: sesionExistente.id },
            data: { ultima_actividad_at: new Date() }
          });
          return sesionExistente;
        }
      }
    }

    const expiresAt = new Date(Date.now() + EXPIRATION_HOURS * 60 * 60 * 1000);

    const nuevaSesion = await prisma.comparecienteAltaSession.create({
      data: {
        usuario_id: finalUsuarioId,
        tipo_persona: tipo_persona || 'FISICA',
        estatus: 'BORRADOR',
        origen_expediente_id: origen_expediente_id || null,
        idempotency_key: idempotency_key || null,
        correlation_id: normalizeCorrelationId(correlation_id),
        borrador_json: {
          tipo_persona: tipo_persona || 'FISICA',
          nacionalidad: 'Mexicana',
          pep_estado: 'PENDIENTE'
        },
        expires_at: expiresAt
      },
      include: {
        cargasTemporales: true
      }
    });

    return nuevaSesion;
  }

  /**
   * Obtiene la sesión activa sin alterar el punto de avance de una extracción.
   */
  static async obtenerSesion(sessionId: string) {
    const sesion = await prisma.comparecienteAltaSession.findUnique({
      where: { id: sessionId },
      include: {
        cargasTemporales: {
          where: { archived_at: null }
        }
      }
    });

    if (!sesion) throw new Error('Sesión de alta no encontrada');

    if (sesion.expires_at < new Date() || sesion.estatus === 'EXPIRADO') {
      await prisma.comparecienteAltaSession.update({
        where: { id: sessionId },
        data: { estatus: 'EXPIRADO' }
      });
      throw new Error('La sesión de alta ha expirado');
    }

    return sesion;
  }

  /**
   * Actualiza el borrador incremental de la sesión
   */
  static async actualizarBorrador(sessionId: string, datosParciales: any) {
    const sesion = await this.obtenerSesion(sessionId);
    if (sesion.estatus === 'EN_EXTRACCION') throw new PlatformDomainError('DOCUMENT_EXTRACTION_IN_PROGRESS', 'Espera a que termine la lectura actual.', 409);
    const borradorActual = (sesion.borrador_json as any) || {};

    const borradorActualizado = {
      ...borradorActual,
      ...Object.fromEntries(Object.entries(datosParciales || {}).filter(([key]) => !key.startsWith('_ia_')))
    };

    return await prisma.comparecienteAltaSession.update({
      where: { id: sessionId, estatus: sesion.estatus },
      data: {
        borrador_json: borradorActualizado,
        tipo_persona: datosParciales.tipo_persona || sesion.tipo_persona,
        ultima_actividad_at: new Date()
      }
    });
  }

  /**
   * Carga de un documento temporal en Supabase Storage
   */
  static async subirDocumentoTemporal(params: {
    sessionId: string;
    usuarioId?: string;
    buffer: Buffer;
    nombreOriginal: string;
    mimeType: string;
    tipoDocumento: string;
  }) {
    const { sessionId, usuarioId, buffer, nombreOriginal, mimeType, tipoDocumento } = params;

    const allowedMimeTypes = new Set([
      'application/pdf',
      'image/jpeg',
      'image/png',
      'image/webp',
      'image/heic',
      'image/heif',
      'image/gif',
      'text/plain',
      'image/bmp',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/xml',
      'application/zip',
    ]);
    if (!allowedMimeTypes.has(mimeType)) {
      throw new Error('Tipo de archivo no permitido. Usa PDF, JPG/JPEG, PNG, WEBP, HEIC/HEIF, GIF, TXT, DOCX, XML o ZIP.');
    }

    const sesion = await prisma.comparecienteAltaSession.findUnique({ where: { id: sessionId } });
    if (!sesion) throw new Error('Sesión de alta no encontrada');

    let finalUsuarioId = sesion.usuario_id;
    if (usuarioId) {
      const u = await prisma.user.findFirst({ where: { id: usuarioId, activo: true } });
      if (u) finalUsuarioId = u.id;
    }

    const sha256 = crypto.createHash('sha256').update(buffer).digest('hex');
    const extension = path.extname(nombreOriginal) || '.pdf';
    const storageKey = `organizations/${requireActorContext().organizationId}/temporales/comparecientes/${sessionId}/${Date.now()}_${crypto.randomBytes(4).toString('hex')}${extension}`;
    const detected = ['OTRO','OTROS','IDENTIFICACION'].includes(tipoDocumento) ? await detectPartyUpload(buffer, mimeType) : undefined;
    const eligible = detected && (tipoDocumento !== 'IDENTIFICACION' || ['INE','PASAPORTE'].includes(detected)) ? detected : undefined;
    const selectedCategory = eligible || tipoDocumento || 'OTROS';

    await uploadFile(buffer, storageKey, mimeType);

    try {
      const cargaTemporal = await prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`party-draft-document:${sessionId}`}))`;
        const active = { alta_session_id: sessionId, archived_at: null, estado: { in: ['TEMPORAL', 'PROCESADO'] as Array<'TEMPORAL'|'PROCESADO'> } };
        const duplicate = await tx.cargaTemporalDocumento.findFirst({ where: { ...active, sha256 }, select: { id: true } });
        if (duplicate) throw new PlatformDomainError('DUPLICATE_DOCUMENT','Este archivo ya está cargado en el borrador, aunque tenga otro nombre.',409);
        // Keep both originals available for review; never displace the current
        // one just because the same type was selected for the whole upload.
        const occupied = partyDocumentSingleSlot(selectedCategory) && await tx.cargaTemporalDocumento.findFirst({
          where: { ...active, tipo_documento: selectedCategory, vigencia: 'VIGENTE' }, select: { id: true },
        });
        return tx.cargaTemporalDocumento.create({
        data: {
          alta_session_id: sessionId,
          usuario_id: finalUsuarioId,
          tipo_documento: occupied ? 'OTROS' : selectedCategory,
          clasificacion_automatica: occupied ? null : eligible ? true : ['OTROS','OTRO','IDENTIFICACION'].includes(selectedCategory) ? null : false,
          nombre_original: nombreOriginal,
          storage_key_temporal: storageKey,
          mime_type: mimeType,
          tamano_bytes: buffer.length,
          sha256,
          estado: 'TEMPORAL',
          expires_at: sesion.expires_at
        }
        });
      });
      return cargaTemporal;
    } catch (dbErr: any) {
      if (!(dbErr instanceof PlatformDomainError)) console.error('[subirDocumentoTemporal] Falló el registro; se revierte la carga.');
      try {
        await deleteFile(storageKey);
      } catch (storageErr) {
        console.warn('[subirDocumentoTemporal] No fue posible retirar la carga del almacenamiento.');
      }
      throw dbErr;
    }
  }

  /**
   * Elimina un documento temporal y crea Job de Compensación si falla
   */
  static async eliminarDocumentoTemporal(cargaId: string) {
    const carga = await prisma.cargaTemporalDocumento.findUnique({ where: { id: cargaId } });
    if (!carga) throw new Error('Documento temporal no encontrado');

    try {
      await deleteFile(carga.storage_key_temporal);
    } catch (err: any) {
      console.warn(`[Compensación] Error eliminando archivo de Storage: ${err.message}`);
      await prisma.storageCompensationJob.create({
        data: {
          carga_temporal_id: carga.id,
          storage_key: carga.storage_key_temporal,
          tipo_operacion: 'ELIMINAR_TEMPORAL',
          estatus: 'PENDIENTE',
          ultimo_error: err.message
        }
      });
    }

    return await prisma.cargaTemporalDocumento.update({
      where: { id: cargaId },
      data: {
        estado: 'DESCARTADO',
        archived_at: new Date()
      }
    });
  }

  /**
   * Clasifica individualmente un documento temporal
   */
  static async clasificarDocumentoTemporal(sessionId: string, cargaId: string, tipoDocumento: string,
    vigencia: 'VIGENTE'|'HISTORICO' = 'VIGENTE', replacement?: string) {
    const category = tipoDocumento === 'OTRO' ? 'OTROS' : tipoDocumento;
    classifyPartyDocument(category);
    if (!['VIGENTE','HISTORICO'].includes(vigencia)) throw new Error('Estado documental no válido.');
    const actor = requireActorContext();
    return prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`party-draft-document:${sessionId}`}))`;
      const docs = await tx.cargaTemporalDocumento.findMany({ where: {
        alta_session_id: sessionId, organization_id: actor.organizationId, archived_at: null, estado: { in: ['TEMPORAL','PROCESADO'] },
        altaSession: { usuario_id: actor.userId, archived_at: null, estatus: { in: ['BORRADOR','PENDIENTE_CONFIRMACION','FALLIDO'] } },
      } });
      if (!docs.some(doc => doc.id === cargaId)) throw new Error('El documento ya no está disponible en este borrador.');
      const occupied = vigencia === 'VIGENTE' && partyDocumentSingleSlot(category)
        ? docs.filter(d => d.id !== cargaId && d.vigencia === 'VIGENTE' && d.tipo_documento === category) : [];
      if (occupied.length > 1 || occupied[0]?.id !== replacement) throw occupiedPartyDocumentError();
      if (replacement) await tx.cargaTemporalDocumento.update({ where: { id: replacement }, data: { vigencia: 'HISTORICO' } });
      return tx.cargaTemporalDocumento.update({ where: { id: cargaId },
        data: { tipo_documento: category, vigencia, clasificacion_automatica: false } });
    });
  }

  /**
   * Lee las fuentes reales mediante el extractor canónico (local o AI Gateway).
   * Conserva resultados parciales y su causa; nunca fabrica campos ni declara
   * procesado un documento cuyo análisis falló.
   */
  static async extraerDatosConIA(sessionId: string, documentoIds: string[], optionalBuffer?: Buffer, requestKey = '', selectedType?: 'FISICA' | 'MORAL') {
    const actor = requireActorContext();
    if (!requestKey.trim()) throw new Error('La extracción requiere una clave de idempotencia.');
    const sesion = await prisma.comparecienteAltaSession.findUnique({ where: { id: sessionId } });
    if (!sesion) throw new Error('Sesión de alta no encontrada');
    if (actor.userId !== sesion.usuario_id) throw new Error('La sesión de alta no pertenece al usuario autenticado.');
    assertDocumentarySourceScope(actor.organizationId, sesion.organization_id);

    const documentosSolicitados = Array.isArray(documentoIds) ? documentoIds : [];

    const cargasTemporales = await prisma.cargaTemporalDocumento.findMany({
      where: {
        alta_session_id: sessionId,
        id: documentosSolicitados.length > 0 ? { in: documentosSolicitados } : undefined,
        vigencia: 'VIGENTE',
        archived_at: null,
        estado: { in: ['TEMPORAL', 'PROCESADO'] }
      }
    });

    if (cargasTemporales.length === 0 && !optionalBuffer) {
      throw new Error('No hay documentos válidos en la sesión para analizar.');
    }

    const lease = new Date();
    const staleBefore = new Date(lease.getTime() - 15 * 60_000);
    if (!['BORRADOR', 'PENDIENTE_CONFIRMACION', 'FALLIDO', 'EN_EXTRACCION'].includes(sesion.estatus) ||
      (sesion.estatus === 'EN_EXTRACCION' && sesion.ultima_actividad_at >= staleBefore)) {
      throw new PlatformDomainError('DOCUMENT_EXTRACTION_IN_PROGRESS','La lectura ya está en curso o el borrador se cerró.',409);
    }
    try {
      await prisma.comparecienteAltaSession.update({
        where: { id: sessionId, estatus: sesion.estatus,
          ...(sesion.estatus === 'EN_EXTRACCION' ? { ultima_actividad_at: { lt: staleBefore } } : {}) },
        data: { estatus: 'EN_EXTRACCION', ultima_actividad_at: lease }
      });
    } catch (error) {
      if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') {
        throw new PlatformDomainError('DOCUMENT_EXTRACTION_IN_PROGRESS','La lectura ya está en curso. Recarga el borrador.',409);
      }
      throw error;
    }
    try {

    // ── 1. DESCARGAR Y VALIDAR TODOS LOS ARCHIVOS REALES ──────────────────────
    const profile = selectedType || sesion.tipo_persona || 'FISICA';
    const checkpoint = optionalBuffer ? undefined : loadPartyCheckpoint(sesion.borrador_json, profile, cargasTemporales);
    const completed = new Set(checkpoint?.sources.filter(source => source.complete).map(source => source.id) || []);
    const reused = cargasTemporales.filter(carga => completed.has(carga.id) && carga.estado === 'PROCESADO');
    const reusedIds = new Set(reused.map(carga => carga.id));
    const recuperados: DocumentoParaExtraccion[] = [];
    const erroresCarga: any[] = [];

    for (const carga of cargasTemporales) {
      try {
        assertDocumentarySourceScope(actor.organizationId, carga.organization_id);
        if (reusedIds.has(carga.id)) continue;
        let buffer: Buffer | undefined;

        // Si se proporcionó un buffer externo y hay solo un doc, usarlo
        if (optionalBuffer && cargasTemporales.length === 1) {
          buffer = optionalBuffer;
        } else {
          buffer = await downloadFile(carga.storage_key_temporal);
        }

        verifyDocumentaryBytes(buffer, { sha256: carga.sha256, sizeBytes: carga.tamano_bytes });

        recuperados.push({
          buffer,
          mimeType: carga.mime_type || 'application/pdf',
          tipoDocumento: carga.tipo_documento || 'OTRO',
          clasificacionAutomatica: carga.clasificacion_automatica === true,
          documentoId: carga.id,
          nombreOriginal: carga.nombre_original
        });
      } catch (loadErr: any) {
        console.error('[extraerDatosConIA] No se pudo cargar un documento temporal.', { documento_id: carga.id });
        erroresCarga.push({
          documento_id: carga.id,
          nombre: carga.nombre_original,
          ...(loadErr instanceof DocumentarySourceError ? { code: loadErr.code } : {}),
          error: loadErr instanceof DocumentarySourceError ? loadErr.message : 'No fue posible recuperar el original.'
        });
      }
    }

    const evidence = await independentPartyEvidence(prisma, actor.organizationId, recuperados);
    const documentosParaIA = evidence.accepted;
    const originAlerts = evidence.ignored.map(document => generatedOriginNotice(document.nombreOriginal));
    if (documentosParaIA.length === 0 && !reused.length) {
      throw new Error(originAlerts.length ? 'Los formatos generados por PRAVIA no son fuentes independientes. Adjunta el documento original.' :
        'No fue posible ejecutar la extracción documental con IA. ' +
        'Ningún documento pudo descargarse correctamente. Los campos permanecen sin cambios.'
      );
    }

    // ── 2. LLAMADA ÚNICA A OPENAI CON TODOS LOS DOCUMENTOS ───────────────────
    // Si falla, el error se propaga sin fallback
    const operationId = `compareciente-alta-extraction:${actor.organizationId}:${sesion.id}:${requestKey}`;
    const newResult: DocumentExtractionResult | undefined = documentosParaIA.length ? await extraerMultiplesDocumentos(documentosParaIA, {
      actor, idempotencyKey: operationId, traceId: operationId, fullProfile: true, corporateProfile:profile==='MORAL',
    }) : undefined;
    const combined = combinePartyCheckpoint(checkpoint?.result, newResult);
    const resultadoIA = profile==='MORAL'?holdCorporateState(combined,[...erroresCarga,...(combined.errores||[])]):combined;

    // ── 3. CONSOLIDAR CAMPOS CON TRAZABILIDAD ─────────────────────────────────
    const personType = (selectedType || sesion.tipo_persona || resultadoIA.tipo_persona_detectado || 'FISICA') as 'FISICA' | 'MORAL';
    const reusedSources = reused.map(doc => ({ documentoId: doc.id, nombreOriginal: doc.nombre_original,
      tipoDocumento: doc.tipo_documento, clasificacionAutomatica: doc.clasificacion_automatica === true }));
    const availableSources = [...reusedSources, ...documentosParaIA];
    const sources = partyDocumentSources(availableSources, resultadoIA.tipos_documentales);
    const campos = resultadoIA.identificadores_ine?.cic && resultadoIA.identificadores_ine?.ocr ? resultadoIA.campos.filter(field => field.campo !== 'folio_identificacion') : resultadoIA.campos;
    const draftCurp = (sesion.borrador_json as { curp?: unknown } | null)?.curp;
    const cotejo = personType === 'FISICA' ? cotejarIneCurp(campos, { ine: resultadoIA.documentos_ine,
      supporting: resultadoIA.curp_cotejo_sources, confirmedCurp: typeof draftCurp === 'string' ? draftCurp : undefined })
      : { fields: campos, warnings: [] };
    const consolidacion = consolidatePartyDocuments(cotejo.fields, sources, personType);
    const erroresExtraccion = [...erroresCarga, ...(resultadoIA.errores || [])];
    {
      const eligibleAddresses = (resultadoIA.domicilios_detectados || []).filter(address => !consolidacion.excludedDocumentIds.includes(address.documento_id || ''));
      const holder = personType === 'MORAL' ? consolidacion.values.razon_social : documentedPartyName(consolidacion.values);
      const resolution = resolvePartyAddresses(eligibleAddresses, sources, Boolean(consolidacion.proposals.nombre_completo || consolidacion.proposals.razon_social?.estado === 'EN_CONFLICTO'), Boolean(erroresExtraccion.length), holder, personType);
      const address = consolidateExtractedFields(resolution.fields);
      consolidacion.reviewWarnings.push(...originAlerts, ...resolution.observations);
      Object.assign(consolidacion.values, address.values);
      Object.assign(consolidacion.proposals, address.proposals);
    }
    const faltantesAplicables = missingApplicableComparecienteFields({ ...resultadoIA, campos: Object.keys(consolidacion.proposals).map(campo => ({ campo, valor: 'PROPUESTO', confianza: 'LECTURA_CLARA' })) }, personType);
    // ZIP members use <source uuid>:<entry>. A failed member keeps its original
    // archive retryable rather than falsely marking the entire source processed.
    const failedDocumentIds = new Set(erroresExtraccion.map((entry) => String(entry.documento_id).split(':')[0]));
    const documentosProcesados = documentosParaIA.filter((document) => !failedDocumentIds.has(document.documentoId));
    const camposCombinados: Record<string, any> = { ...consolidacion.values };
    const propuestaRespuesta: Record<string, any> = { ...consolidacion.proposals };

    // ── 4c. DATOS DE CONTACTO (TELÉFONO Y CORREO ELECTRONICO) ─────────────────
    const telVal = camposCombinados.telefono || camposCombinados.celular || camposCombinados.telefono_1 || camposCombinados.numero_contacto;
    if (telVal) {
      camposCombinados.telefono = telVal;
    }
    const mailVal = camposCombinados.correo_electronico || camposCombinados.correo || camposCombinados.email || camposCombinados.correo_1;
    if (mailVal) {
      camposCombinados.correo = mailVal;
      camposCombinados.correo_electronico = mailVal;
    }

    // The filename/upload category is not evidence of the issuing authority.
    // Only the sourced extraction may propose it (a passport may be foreign).

    const borradorLimpio = privateCheckpoint(sesion.borrador_json);
    const priorProposals = (borradorLimpio._ia_propuesta || {}) as Record<string, {valor?: unknown}>;
    for (const [key, proposal] of Object.entries(priorProposals)) {
      if (proposal.valor !== undefined && borradorLimpio[key] === proposal.valor) delete borradorLimpio[key];
    }
    // Missing documentary evidence never deletes manually entered draft data.

    const borradorMejorado = {
      ...camposCombinados,
      ...Object.fromEntries(Object.entries(borradorLimpio).filter(([, value]) => typeof value === 'string' ? value.trim() : value != null)),
      tipo_persona: personType,
      pep_estado: 'PENDIENTE',

      domicilios_detectados: [],
      actividades_economicas: resultadoIA.actividades_economicas || [],
      regimenes: resultadoIA.regimenes || [],
      _ia_resumen: resultadoIA.resumen_ejecutivo || `Extracción completada sobre ${documentosParaIA.length} documentos.`,
      _ia_alertas: [...(resultadoIA.alertas || []), ...cotejo.warnings, ...consolidacion.reviewWarnings],
      _ia_faltantes: faltantesAplicables,
      _ia_errores: erroresExtraccion,
      _ia_estructura_persona_moral: resultadoIA.estructura_persona_moral || null,
      _ia_conflictos: consolidacion.conflicts,
      _ia_propuesta: propuestaRespuesta,
      _ia_proveedor: resultadoIA.proveedor,
      _ia_modelo: resultadoIA.modelo,
      _ia_uso: resultadoIA.uso || null,
      _ia_usos: resultadoIA.usos || (resultadoIA.uso ? [resultadoIA.uso] : []),
      _ia_documentos_curp: resultadoIA.documentos_curp || [],
      _ia_documentos_csf: resultadoIA.documentos_csf || [],
      _ia_identificadores_ine: consolidacion.proposals.nombre_completo ? {} : resultadoIA.identificadores_ine || {},
      _ia_lecturas_descartadas: resultadoIA.lecturas_descartadas || [],
    };

    const clasificaciones = await prisma.$transaction(async tx => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`party-draft-document:${sessionId}`}))`;
      const current = await tx.cargaTemporalDocumento.findMany({ where: { alta_session_id: sessionId, archived_at: null,
        vigencia: 'VIGENTE', estado: { in: ['TEMPORAL','PROCESADO'] } } });
      const plan = partyClassificationPlan(current.map(d => ({ id: d.id, category: d.tipo_documento, manual: d.clasificacion_automatica === false })),
        resultadoIA.tipos_documentales?.filter(t => documentosProcesados.some(d => d.documentoId === t.documento_id)));
      const auto = new Map(plan.filter(item => !item.occupied).map(item => [item.id, item.category]));
      const savedCheckpoint = makePartyCheckpoint(profile, cargasTemporales.map(doc => ({ ...doc, tipo_documento: auto.get(doc.id) || doc.tipo_documento })),
        availableSources, new Set([...reusedIds, ...documentosProcesados.map(doc => doc.documentoId)]), resultadoIA);
      await tx.comparecienteAltaSession.update({
        where: { id: sessionId, estatus: 'EN_EXTRACCION', ultima_actividad_at: lease },
        data: { estatus: 'PENDIENTE_CONFIRMACION', borrador_json: JSON.parse(JSON.stringify({ ...borradorMejorado, [EXTRACTION_CHECKPOINT_KEY]: profile==='MORAL' && erroresExtraccion.length ? undefined : savedCheckpoint })) as Prisma.InputJsonValue,
          tipo_persona: personType }
      });
      for (const doc of documentosProcesados) {
        const detected = plan.find(item => item.id === doc.documentoId && !item.occupied);
        await tx.cargaTemporalDocumento.update({ where: { id: doc.documentoId, archived_at: null, vigencia: 'VIGENTE' },
          data: { estado: 'PROCESADO', ...(detected ? { tipo_documento: detected.category, clasificacion_automatica: true } : {}) } });
      }
      return plan;
    });

    return {
      success: true,
      procesados: documentosProcesados.length,
      reutilizados: reused.length,
      clasificaciones,
      errores: erroresExtraccion,
      sesion_id: sessionId,
      propuesta: propuestaRespuesta,
      values: camposCombinados,
      conflictos: consolidacion.conflicts,
      faltantes: faltantesAplicables,
      domicilios_detectados: [],
      documentos_curp: resultadoIA.documentos_curp || [],
      documentos_csf: resultadoIA.documentos_csf || [],
      identificadores_ine: consolidacion.proposals.nombre_completo ? {} : resultadoIA.identificadores_ine || {},
      resultado: {
        proveedor: resultadoIA.proveedor,
        modelo: resultadoIA.modelo,
        tipo_persona_detectado: resultadoIA.tipo_persona_detectado || 'FISICA',
        resumen_ejecutivo: resultadoIA.resumen_ejecutivo || '',
        alertas: [...(resultadoIA.alertas || []), ...cotejo.warnings, ...consolidacion.reviewWarnings],
        faltantes: faltantesAplicables,
        estructura_persona_moral: resultadoIA.estructura_persona_moral,
        campos: cotejo.fields,
        documentos_curp: resultadoIA.documentos_curp || [],
        uso: resultadoIA.uso || null,
        usos: resultadoIA.usos || (resultadoIA.uso ? [resultadoIA.uso] : []),
      },
      borrador_actualizado: borradorMejorado
    };
    } catch (error) {
      try {
        await prisma.comparecienteAltaSession.update({
          where: { id: sessionId, estatus: 'EN_EXTRACCION', ultima_actividad_at: lease },
          data: { estatus: 'FALLIDO' }
        });
      } catch { /* Do not overwrite a newer attempt or a cancelled session. */ }
      throw error;
    }
  }


  /**
   * Confirma la sesión y registra el compareciente definitivo en PostgreSQL
   */
  static async confirmarAltaDefinitiva(params: {
    sessionId: string;
    usuarioId?: string;
    datosFormulario: any;
    documentosIntegrarIds: string[];
  }) {
    const { sessionId, usuarioId, datosFormulario, documentosIntegrarIds } = params;

    const sesion = await this.obtenerSesion(sessionId);
    const organizationId = requireActorContext().organizationId;
    let finalUsuarioId = sesion.usuario_id;

    if (usuarioId) {
      const u = await prisma.user.findFirst({ where: { id: usuarioId } });
      if (u) finalUsuarioId = u.id;
    }

    const {
      tipo_persona,
      tratamiento,
      nombre,
      apellido_paterno,
      apellido_materno,
      aliases,
      curp,
      rfc,
      sexo,
      fecha_nacimiento,
      lugar_nacimiento,
      pais_nacimiento,
      nacionalidad,
      estado_civil,
      regimen_matrimonial,
      escolaridad,
      ocupacion,
      actividad_economica,
      giro,
      pep_estado,
      relacion_pep,
      telefono,
      correo,

      // Identificación
      tipo_identificacion,
      folio_identificacion,
      autoridad_emisora,
      pais_emisor,
      fecha_expedicion_identificacion,
      fecha_vencimiento_identificacion,
      identificacion_principal,

      // Domicilio
      domicilio_pais,
      domicilio_estado,
      domicilio_municipio,
      domicilio_ciudad,
      domicilio_colonia,
      domicilio_calle,
      domicilio_exterior,
      domicilio_interior,
      domicilio_cp,
      domicilio_referencias,
      tipo_domicilio,
      documento_soporte_domicilio,
      observaciones,

      // Moral
      razon_social,
      nombre_comercial,
      tipo_societario,
      admision_extranjeros,
      nacionalidad_moral,
      pais_constitucion,
      fecha_constitucion,
      duracion_moral,
      objeto_social_resumido,
      escritura_constitutiva,
      fecha_escritura,
      notario_nombre,
      numero_notaria,
      municipio_notaria,
      estado_notaria,
      folio_mercantil,
      fecha_inscripcion,
      domicilio_social_fiscal,
      representante_nombre,
      instrumento_representacion
    } = datosFormulario;

    const esFisica = tipo_persona === 'FISICA';
    const upper = (value: unknown) => String(value ?? '').trim().toLocaleUpperCase('es-MX');
    const nombreNormalizado = upper(nombre);
    const apellidoPaternoNormalizado = upper(apellido_paterno);
    const apellidoMaternoNormalizado = upper(apellido_materno);
    const razonSocialNormalizada = upper(razon_social);
    const nombreCompleto = esFisica ? `${nombreNormalizado} ${apellidoPaternoNormalizado} ${apellidoMaternoNormalizado}`.trim() : razonSocialNormalizada;
    if (!nombreCompleto) throw new Error(esFisica ? 'El nombre de la persona física es obligatorio.' : 'La razón social es obligatoria.');
    const cleanCurp = esFisica ? validateCurp(curp) : null;
    const cleanRfc = validateRfc(rfc, esFisica ? 'FISICA' : 'MORAL');
    const birthDate = esFisica ? validateOptionalDate(fecha_nacimiento, 'La fecha de nacimiento') : null;
    const incorporationDate = !esFisica ? validateOptionalDate(fecha_constitucion, 'La fecha de constitución') : null;

    return await prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:compareciente-alta-confirm:${sessionId}`}))`);
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`party-draft-document:${sessionId}`}))`;
      const currentSession = await tx.comparecienteAltaSession.findFirst({
        where: { id: sessionId, organization_id: organizationId, archived_at: null },
        include: { cargasTemporales: { where: { archived_at: null } } },
      });
      if (!currentSession) throw new Error('Sesión de alta no encontrada');
      const currentDraft = (currentSession.borrador_json as any) || {};
      const finalCorrelationId = normalizeCorrelationId(currentSession.correlation_id);
      if (currentSession.estatus === 'COMPLETADO' && currentDraft._resultado_compareciente_id) {
        const existing = await tx.compareciente.findFirst({ where: { id: String(currentDraft._resultado_compareciente_id), organization_id: organizationId, archived_at: null } });
        if (!existing) throw new Error('La confirmación previa no conserva un Compareciente resoluble.');
        return { compareciente: existing, docs_integrados_count: Number(currentDraft._resultado_docs_integrados_count || 0),documentos_integrados:currentDraft._resultado_documentos_integrados || {} };
      }
      const identityKey = cleanCurp || cleanRfc || nombreCompleto.toUpperCase();
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:compareciente:${identityKey}`}))`);
      const duplicate = esFisica
        ? await tx.personaFisica.findFirst({
            where: {
              archived_at: null,
              OR: [
                ...(cleanCurp ? [{ curp: { equals: cleanCurp, mode: 'insensitive' as const } }] : []),
                ...(cleanRfc ? [{ rfc: { equals: cleanRfc, mode: 'insensitive' as const } }] : []),
              ],
            },
            select: { compareciente_id: true },
          })
        : cleanRfc
          ? await tx.personaMoral.findFirst({
              where: { archived_at: null, rfc: { equals: cleanRfc, mode: 'insensitive' } },
              select: { compareciente_id: true },
            })
          : null;
      if (duplicate) {
        throw new Error(`Ya existe un compareciente con el mismo identificador (${duplicate.compareciente_id}). Vincula el registro existente.`);
      }

      // 1. Crear Compareciente Maestro
      const compareciente = await tx.compareciente.create({
        data: {
          tipo_persona: tipo_persona || 'FISICA',
          nombre_busqueda: nombreCompleto.toUpperCase(),
          observaciones: String(observaciones || '').trim() || null,
          estatus: 'ACTIVO',
          creado_por_id: finalUsuarioId
        }
      });

      // 2. Si es Persona Física, crear perfil PersonaFisica
      if (esFisica) {
        // Normalizar sexo al enum exacto de Prisma (MASCULINO | FEMENINO | OTRO | null)
        const sexoNormalizado = normalizarSexo(sexo);
        await tx.personaFisica.create({
          data: {
            compareciente_id: compareciente.id,
            nombre: nombreNormalizado,
            apellido_paterno: apellidoPaternoNormalizado || null,
            apellido_materno: apellidoMaternoNormalizado || null,
            nombre_completo_calculado: nombreCompleto,
            sexo: sexoNormalizado,
            fecha_nacimiento: birthDate,
            lugar_nacimiento: lugar_nacimiento || null,
            pais_nacimiento: pais_nacimiento || null,
            nacionalidad: nacionalidad || 'Mexicana',
            curp: cleanCurp,
            rfc: cleanRfc,
            estado_civil: estado_civil || null,
            regimen_matrimonial: estado_civil === 'CASADO' ? regimen_matrimonial : null,
            escolaridad: escolaridad || null,
            ocupacion: ocupacion || null,
            actividad_economica: selectedPartyOption('actividad_economica',actividad_economica),
            giro: selectedPartyOption('giro',giro),
            pep: pep_estado === 'SI',
            pep_estado: pep_estado || 'PENDIENTE',
            relacion_pep: pep_estado === 'SI' ? relacion_pep : null
          }
        });
      } else {
        // 3. Si es Persona Moral, crear perfil PersonaMoral
        await tx.personaMoral.create({
          data: {
            compareciente_id: compareciente.id,
            razon_social: razonSocialNormalizada,
            nombre_comercial: upper(nombre_comercial) || null,
            tipo_societario: tipo_societario || null,
            actividad_economica: selectedPartyOption('actividad_economica',actividad_economica),
            giro: selectedPartyOption('giro',giro),
            admision_extranjeros: admissionClause(admision_extranjeros),
            rfc: cleanRfc,
            nacionalidad: nacionalidad_moral || 'Mexicana',
            fecha_constitucion: incorporationDate,
            duracion: duracion_moral || 'Indefinida',
            objeto_social_resumido: objeto_social_resumido || null,
            folio_mercantil: folio_mercantil || null,
            fecha_inscripcion_mercantil: validateOptionalDate(fecha_inscripcion, 'La fecha de inscripción mercantil'),
          }
        });
      }

      for (const [index, alias] of (Array.isArray(aliases) ? aliases : []).map((value: unknown) => upper(value)).filter(Boolean).entries()) {
        await tx.comparecienteAlias.create({
          data: { compareciente_id: compareciente.id, alias, principal: index === 0 },
        });
      }

      const contactValues = [
        telefono ? { tipo: 'TELEFONO' as const, valor: String(telefono).trim() } : null,
        correo ? { tipo: 'CORREO' as const, valor: String(correo).trim().toLowerCase() } : null,
      ].filter((value): value is { tipo: 'TELEFONO' | 'CORREO'; valor: string } => Boolean(value?.valor));
      for (const [index, contact] of contactValues.entries()) {
        await tx.comparecienteContacto.create({
          data: {
            compareciente_id: compareciente.id,
            tipo: contact.tipo,
            valor: contact.valor,
            principal: index === 0,
            creado_por_id: finalUsuarioId,
          },
        });
      }

      // 4. Crear Domicilios (PARTICULAR y FISCAL) desde el formulario y/o borrador de IA
      const {
        dom_particular_calle, dom_particular_exterior, dom_particular_interior,
        dom_particular_colonia, dom_particular_cp, dom_particular_municipio,
        dom_particular_ciudad, dom_particular_localidad, dom_particular_estado, dom_particular_pais, dom_particular_referencias,
        dom_particular_documento,

        dom_fiscal_calle, dom_fiscal_exterior, dom_fiscal_interior,
        dom_fiscal_colonia, dom_fiscal_cp, dom_fiscal_municipio,
        dom_fiscal_ciudad, dom_fiscal_localidad, dom_fiscal_estado, dom_fiscal_pais, dom_fiscal_referencias,
        dom_fiscal_documento
      } = datosFormulario;

      // Fallback a los campos genéricos si no vienen prefijados
      const partCalle = dom_particular_calle || domicilio_calle;
      const partExterior = dom_particular_exterior || domicilio_exterior;
      const partInterior = dom_particular_interior || domicilio_interior;
      const partColonia = dom_particular_colonia || domicilio_colonia;
      const partCp = dom_particular_cp || domicilio_cp;
      const partMunicipio = dom_particular_municipio || domicilio_municipio;
      const partEstado = dom_particular_estado || domicilio_estado;
      const partPais = dom_particular_pais || domicilio_pais || 'México';
      const partRef = dom_particular_referencias || domicilio_referencias;
      const partDoc = dom_particular_documento || documento_soporte_domicilio;

      let creoParticular = false;
      if (esFisica && (partCalle || partColonia || partCp || partMunicipio)) {
        await tx.comparecienteDomicilio.create({
          data: {
            compareciente_id: compareciente.id,
            tipo: 'PARTICULAR',
            calle: partCalle || null,
            exterior: partExterior || null,
            interior: partInterior || null,
            colonia: partColonia || null,
            codigo_postal: partCp || null,
            municipio: partMunicipio || null,
            localidad: dom_particular_localidad || dom_particular_ciudad || domicilio_ciudad || null,
            estado: partEstado || null,
            pais: partPais || 'México',
            referencia: partRef || null,
            comprobado: Boolean(partDoc),
            principal: true,
            creado_por_id: finalUsuarioId
          }
        });
        creoParticular = true;
      }

      const socialFields = ['calle', 'exterior', 'interior', 'colonia', 'codigo_postal', 'municipio', 'localidad', 'estado'] as const;
      const social = Object.fromEntries(socialFields.map(field => [field, String(datosFormulario[`dom_social_${field}`] || '').trim() || null]));
      const creoSocial = !esFisica && Object.values(social).some(Boolean);
      if (creoSocial) {
        await tx.comparecienteDomicilio.create({ data: {
          ...social, compareciente_id: compareciente.id, tipo: 'SOCIAL', principal: true,
          pais: String(datosFormulario.dom_social_pais || 'México').trim(), creado_por_id: finalUsuarioId,
        } });
      }

      if (dom_fiscal_calle || dom_fiscal_colonia || dom_fiscal_cp || dom_fiscal_municipio) {
        await tx.comparecienteDomicilio.create({
          data: {
            compareciente_id: compareciente.id,
            tipo: 'FISCAL',
            calle: dom_fiscal_calle || null,
            exterior: dom_fiscal_exterior || null,
            interior: dom_fiscal_interior || null,
            colonia: dom_fiscal_colonia || null,
            codigo_postal: dom_fiscal_cp || null,
            municipio: dom_fiscal_municipio || null,
            localidad: dom_fiscal_localidad || dom_fiscal_ciudad || null,
            estado: dom_fiscal_estado || null,
            pais: dom_fiscal_pais || 'México',
            referencia: dom_fiscal_referencias || null,
            comprobado: Boolean(dom_fiscal_documento),
            principal: !creoParticular && !creoSocial,
            creado_por_id: finalUsuarioId
          }
        });
      }

      // Si no se creó ninguno desde los datos explícitos del formulario, revisar borradorJson.domicilios_detectados
      if (esFisica && !creoParticular && !dom_fiscal_calle) {
        const borradorJson = (currentSession.borrador_json as any) || {};
        const domiciliosDetectados: any[] = borradorJson.domicilios_detectados || [];
        const TIPO_MAP: Record<string, string> = {
          FISCAL: 'FISCAL',
          COMPROBADO: 'PARTICULAR',
          IDENTIFICACION: 'OTRO'
        };

        for (let i = 0; i < domiciliosDetectados.length; i++) {
          const d = domiciliosDetectados[i];
          const tipoDB = TIPO_MAP[d.tipo_sugerido] || 'PARTICULAR';
          await tx.comparecienteDomicilio.create({
            data: {
              compareciente_id: compareciente.id,
              tipo: tipoDB as any,
              calle: d.calle || null,
              exterior: d.numero_exterior || null,
              interior: d.numero_interior || null,
              colonia: d.colonia || null,
              codigo_postal: d.codigo_postal || null,
              municipio: d.municipio || null,
              localidad: d.localidad || d.ciudad || null,
              estado: d.estado || null,
              pais: d.pais || 'México',
              comprobado: d.tipo_sugerido === 'COMPROBADO',
              principal: i === 0,
              creado_por_id: finalUsuarioId
            }
          });
        }
      }


      // 5. Crear Identificación Oficial si se proporcionó folio o tipo
      if (folio_identificacion) {
        await tx.comparecienteIdentificacion.create({
          data: {
            compareciente_id: compareciente.id,
            tipo_identificacion: tipo_identificacion || 'INE',
            numero: folio_identificacion,
            autoridad_emisora: autoridad_emisora || null,
            pais_emisor: pais_emisor || 'México',
            fecha_expedicion: fecha_expedicion_identificacion ? new Date(fecha_expedicion_identificacion) : null,
            fecha_vencimiento: fecha_vencimiento_identificacion ? new Date(fecha_vencimiento_identificacion) : null,
            principal: identificacion_principal !== false,
            creado_por_id: finalUsuarioId
          }
        });
      }

      // 6. Integrar documentos temporales seleccionados al Archivo Documental definitivo
      let docsIntegradosCount = 0;
      const documentosDefinitivos = new Map<string, string>();
      if (Array.isArray(documentosIntegrarIds) && documentosIntegrarIds.length > 0) {
        const temporalesIntegrar = await tx.cargaTemporalDocumento.findMany({
          where: {
            id: { in: documentosIntegrarIds },
            alta_session_id: sessionId,
            archived_at: null
          }
        });

        const occupiedSlots = new Set<string>();
        for (const tempDoc of temporalesIntegrar) {
          const hint = String(tempDoc.tipo_documento || '').toUpperCase();
          const categoria = Object.values(TipoDocumentoCompareciente).includes(hint as TipoDocumentoCompareciente) || ['INE', 'PASAPORTE', 'TARJETA_RESIDENTE', 'GENERALES'].includes(hint) ? hint : hint.includes('FISCAL') || hint.includes('CSF') ? 'CONSTANCIA_FISCAL'
            : hint.includes('DOMICILIO') || hint.includes('CFE') ? 'COMPROBANTE_DOMICILIO'
              : hint.includes('CURP') ? 'CURP'
                : hint.includes('NACIMIENTO') ? 'ACTA_NACIMIENTO'
                  : hint.includes('CONSTITUT') ? 'ACTA_CONSTITUTIVA'
                    : hint.includes('INE') || hint.includes('PASAPORTE') || hint.includes('IDENTIFICACION') ? 'IDENTIFICACION'
                      : 'OTROS';
          const classification = classifyPartyDocument(categoria);
          if (tempDoc.vigencia !== 'HISTORICO' && partyDocumentSingleSlot(categoria)) {
            if (occupiedSlots.has(categoria)) throw occupiedPartyDocumentError();
            occupiedSlots.add(categoria);
          }
          const docMaestro = await tx.documento.create({
            data: {
              nombre_original: tempDoc.nombre_original,
              nombre_interno: path.basename(tempDoc.storage_key_temporal),
              tipo: tempDoc.tipo_documento,
              categoria: 'PROYECTO',
              storage_key: tempDoc.storage_key_temporal,
              mime_type: tempDoc.mime_type,
              size_bytes: tempDoc.tamano_bytes,
              checksum_sha256: tempDoc.sha256,
              subido_por_id: finalUsuarioId
            }
          });

          await tx.comparecienteDocumento.create({
            data: {
              compareciente_id: compareciente.id,
              documento_id: docMaestro.id,
              ...classification,
              vigencia: tempDoc.vigencia,
              clasificacion_automatica: tempDoc.clasificacion_automatica,
              creado_por_id: finalUsuarioId
            }
          });
          await tx.auditLog.create({ data: {
            user_id: finalUsuarioId, accion: 'CARGAR_DOCUMENTO_COMPARECIENTE', entidad: 'Documento', entidad_id: docMaestro.id,
            valores_nuevos: { nombre: tempDoc.nombre_original, categoria },
            detalles: { modulo: 'COMPARECIENTES', compareciente_id: compareciente.id, origen: 'ALTA_SESSION' },
            correlation_id: finalCorrelationId,
          } });
          documentosDefinitivos.set(tempDoc.id, docMaestro.id);

          await tx.cargaTemporalDocumento.update({
            where: { id: tempDoc.id },
            data: { estado: 'CONFIRMADO' }
          });

          docsIntegradosCount++;
        }
      }

      // 7. Conservar la procedencia de cada propuesta, incluso si fue corregida o quedó en conflicto.
      const borradorIA = (currentSession.borrador_json as any) || {};
      const propuestaIA = borradorIA._ia_propuesta && typeof borradorIA._ia_propuesta === 'object'
        ? borradorIA._ia_propuesta as Record<string, any>
        : {};
      const cargasSesion = new Set(currentSession.cargasTemporales.map((item) => item.id));
      const normalizeSourceValue = (value: unknown) => String(value ?? '').trim().toUpperCase().replace(/\s+/g, ' ');
      for (const [campo, propuesta] of Object.entries(propuestaIA)) {
        const alternatives = propuesta?.estado === 'EN_CONFLICTO' && Array.isArray(propuesta.alternativas)
          ? propuesta.alternativas
          : [propuesta];
        for (const alternative of alternatives) {
          const tempId = cargasSesion.has(alternative?.documento_id) ? alternative.documento_id : null;
          const integratedDocumentId = tempId ? documentosDefinitivos.get(tempId) || null : null;
          const sourcePage = alternative?.pagina;
          const detected = alternative?.valor === undefined ? null : String(alternative.valor);
          const confirmed = datosFormulario[campo] === undefined ? null : String(datosFormulario[campo]);
          const sourceState = propuesta?.estado === 'EN_CONFLICTO'
            ? confirmed === null || confirmed.trim() === ''
              ? 'EN_CONFLICTO'
              : normalizeSourceValue(confirmed) === normalizeSourceValue(detected)
                ? 'CONFIRMADO'
                : 'DESCARTADO'
            : confirmed === null || confirmed.trim() === ''
              ? 'DESCARTADO'
              : normalizeSourceValue(confirmed) === normalizeSourceValue(detected)
                ? 'CONFIRMADO'
                : 'EDITADO_MANUALMENTE';
          await tx.comparecienteDatoFuente.create({
            data: {
              organization_id: organizationId,
              compareciente_id: compareciente.id,
              campo,
              entidad_destino: esFisica ? 'PersonaFisica' : 'PersonaMoral',
              valor_detectado: detected,
              valor_confirmado: sourceState === 'EN_CONFLICTO' ? null : confirmed,
              documento_id: integratedDocumentId,
              carga_temporal_id: tempId,
              pagina: integratedDocumentId && Number.isSafeInteger(sourcePage) && sourcePage > 0 && sourcePage <= 2147483647 ? sourcePage : null,
              fragmento_fuente: integratedDocumentId && typeof alternative?.fragmento === 'string' ? alternative.fragmento.slice(0, 4000) : null,
              proveedor_ia: borradorIA._ia_proveedor || 'OpenAI',
              modelo_ia: borradorIA._ia_modelo || null,
              confianza: alternative?.confianza || null,
              estado: sourceState as any,
              confirmado_por_id: sourceState === 'CONFIRMADO' || sourceState === 'EDITADO_MANUALMENTE' ? finalUsuarioId : null,
              confirmado_at: sourceState === 'CONFIRMADO' || sourceState === 'EDITADO_MANUALMENTE' ? new Date() : null,
              correlation_id: finalCorrelationId,
            },
          });
        }
        const confirmedConflictValue = datosFormulario[campo] === undefined ? '' : String(datosFormulario[campo]).trim();
        const matchesAlternative = alternatives.some((alternative: any) => normalizeSourceValue(alternative?.valor) === normalizeSourceValue(confirmedConflictValue));
        if (propuesta?.estado === 'EN_CONFLICTO' && confirmedConflictValue && !matchesAlternative) {
          await tx.comparecienteDatoFuente.create({
            data: {
              organization_id: organizationId,
              compareciente_id: compareciente.id,
              campo,
              entidad_destino: esFisica ? 'PersonaFisica' : 'PersonaMoral',
              valor_confirmado: confirmedConflictValue,
              proveedor_ia: borradorIA._ia_proveedor || 'OpenAI',
              modelo_ia: borradorIA._ia_modelo || null,
              estado: 'EDITADO_MANUALMENTE',
              confirmado_por_id: finalUsuarioId,
              confirmado_at: new Date(),
              correlation_id: finalCorrelationId,
            },
          });
        }
      }

      // 8. Marcar sesión como COMPLETADA
      await tx.comparecienteAltaSession.update({
        where: { id: sessionId },
        data: {
          estatus: 'COMPLETADO',
          confirmado_at: new Date(),
          borrador_json: { ...privateCheckpoint(currentDraft), _resultado_compareciente_id: compareciente.id, _resultado_docs_integrados_count: docsIntegradosCount, _resultado_documentos_integrados:Object.fromEntries(documentosDefinitivos) } as Prisma.InputJsonValue
        }
      });
      await tx.auditLog.create({ data: {
        user_id: finalUsuarioId, accion: esFisica ? 'CREAR_PERSONA_FISICA' : 'CREAR_PERSONA_MORAL', entidad: 'Compareciente', entidad_id: compareciente.id,
        valores_nuevos: { tipo_persona: tipo_persona || 'FISICA', nombre_busqueda: nombreCompleto, documentos_integrados: docsIntegradosCount },
        detalles: { modulo: 'COMPARECIENTES', origen: 'WORKSPACE_UNICO', campos_confirmados: Object.keys(datosFormulario) },
        correlation_id: finalCorrelationId,
      } });
      await enqueueComparecienteCreatedTx(tx, {
        organizationId, comparecienteId: compareciente.id, actorUserId: finalUsuarioId,
        tipoPersona: esFisica ? 'FISICA' : 'MORAL', identityLabel: nombreCompleto,
        correlationId: finalCorrelationId,
      });

      return {
        compareciente,
        docs_integrados_count: docsIntegradosCount,
        documentos_integrados:Object.fromEntries(documentosDefinitivos)
      };
    });
  }

  /**
   * Descarga un documento temporal desde Supabase y lo devuelve como Buffer
   * para servirlo en streaming al frontend (evita CORS y URL firmadas)
   */
  static async streamDocumentoTemporal(cargaId: string) {
    const carga = await prisma.cargaTemporalDocumento.findUnique({ where: { id: cargaId } });
    if (!carga) throw new Error('Documento temporal no encontrado');
    if (carga.archived_at) throw new Error('Este documento ha sido archivado y no está disponible');

    const buffer = await downloadFile(carga.storage_key_temporal);

    return {
      buffer,
      mimeType: carga.mime_type || 'application/pdf',
      fileName: carga.nombre_original,
      tamano: carga.tamano_bytes
    };
  }

  /**
   * Cancela la sesión de alta y encola limpieza de almacenamiento
   */
  static async cancelarSesion(sessionId: string) {
    const sesion = await prisma.comparecienteAltaSession.findUnique({
      where: { id: sessionId },
      include: { cargasTemporales: true }
    });

    if (!sesion) throw new Error('Sesión de alta no encontrada');

    for (const carga of sesion.cargasTemporales) {
      try {
        await deleteFile(carga.storage_key_temporal);
      } catch (err: any) {
        await prisma.storageCompensationJob.create({
          data: {
            carga_temporal_id: carga.id,
            storage_key: carga.storage_key_temporal,
            tipo_operacion: 'ELIMINAR_TEMPORAL',
            estatus: 'PENDIENTE',
            ultimo_error: err.message
          }
        });
      }
    }

    return await prisma.comparecienteAltaSession.update({
      where: { id: sessionId },
      data: {
        estatus: 'CANCELADO',
        cancelado_at: new Date(),
        borrador_json: {}
      }
    });
  }
}

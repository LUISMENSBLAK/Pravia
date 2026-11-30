import { Prisma, PrismaClient } from '@prisma/client';
import type { Request } from 'express';
import { CotizacionBusinessError, evaluateConversionEligibility } from '../domain/cotizacionWorkflow';
import { ExpedienteOpeningService } from './expedienteOpening.service';
import { attachGeneratedFeeToExpediente } from './honorarioRecognition.service';
import { ExpedienteBudgetService } from './expedienteBudget.service';
import {
  assertQuoteReplay,
  assertQuoteVersion,
  failQuote,
  quoteActionResult,
  quoteEffectiveAt,
  quoteHash,
  quoteKey,
} from '../domain/cotizacionContract';
import { recordQuoteTransitionInTransaction } from './cotizacionWorkflow.service';
import { createQuoteOperationalSnapshotInTransaction } from './quoteBudget.service';
import { ExpedienteActosService } from './expedienteActos.service';
import { ExpedienteSeguimientoService } from './expedienteSeguimiento.service';
import { quoteClientName } from '../domain/quoteIdentity';
import { effectiveQuotePropertyValues } from '../domain/quotePropertyValues';
import { CaseSheetService } from './caseSheet.service';

type Actor = NonNullable<Request['user']>;

export interface ConvertCotizacionInput {
  cotizacionId: string;
  actorUserId?: string;
  actorOrganizationId: string;
  actorSessionId?: string;
  actor?: Actor;
  abogadoId?: string;
  folioSeries?: string | null;
  tipoActoId?: string;
  correlationId?: string;
  expectedVersion?: unknown;
  idempotencyKey?: unknown;
  confirm?: unknown;
  effectiveAt?: unknown;
  solicitanteCaracterPorActo?: Record<string, string | null>;
  formalApplicantId?: unknown;
}

export interface ConvertCotizacionResult {
  expediente: any;
  alreadyConverted: boolean;
  correlationId: string;
  validatedAdvanceTotal: number;
  ficha_expediente?: Awaited<ReturnType<CaseSheetService['automatic']>>;
}

export class CotizacionConversionService {
  constructor(private readonly prisma: PrismaClient) {}

  async convert(input: ConvertCotizacionInput): Promise<ConvertCotizacionResult> {
    if (!input.cotizacionId) {
      throw new CotizacionBusinessError('cotizacion_id es obligatorio.', 'COTIZACION_ID_REQUIRED');
    }

    const correlationId = input.correlationId || crypto.randomUUID();

    const result: ConvertCotizacionResult = await this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:cot001:${input.actorOrganizationId}:${input.cotizacionId}`}))`);

      const cotizacion = await tx.cotizacion.findFirst({
        where: { id: input.cotizacionId, organization_id: input.actorOrganizationId },
        include: {
          predio_principal: true,
          prospecto: true,
          expediente: true,
          conceptos: { orderBy: { orden: 'asc' } },
          versiones: { orderBy: { version: 'desc' }, include: { conceptos: { orderBy: { orden: 'asc' } } } },
          pagos: true,
          transicion_actual: true,
          actos: { include: { tipo_acto: true }, orderBy: { orden: 'asc' } },
          solicitante_formal: { select: { id: true, nombre_busqueda: true, estatus: true, archived_at: true } },
        },
      });

      if (!cotizacion) {
        throw new CotizacionBusinessError('Cotización no encontrada.', 'COTIZACION_NOT_FOUND', 404);
      }

      const canonical = Boolean(cotizacion.etapa_contractual);
      const requestedApplicant = input.formalApplicantId;
      if (requestedApplicant !== undefined && (!canonical || typeof requestedApplicant !== 'string' || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(requestedApplicant))) {
        throw new CotizacionBusinessError('Selecciona un compareciente válido en la cotización actual.', 'COTIZACION_FORMAL_APPLICANT_INVALID', 400);
      }
      const key = canonical ? quoteKey(input.idempotencyKey) : null;
      const hash = canonical ? quoteHash({
        cotizacionId: input.cotizacionId,
        tipoActoId: input.tipoActoId ?? null,
        abogadoId: input.abogadoId ?? null,
        folioSeries: input.folioSeries ?? null,
        expectedVersion: input.expectedVersion,
        effectiveAt: input.effectiveAt,
        actor: input.actorUserId,
        solicitanteCaracterPorActo: input.solicitanteCaracterPorActo,
        ...(requestedApplicant ? { formalApplicantId: requestedApplicant } : {}),
      }) : null;
      const replay = canonical && key
        ? await tx.cotizacionTransicion.findFirst({ where: {
          organization_id: input.actorOrganizationId,
          cotizacion_id: input.cotizacionId,
          idempotency_key: key,
        } })
        : null;
      if (replay) {
        assertQuoteReplay(replay, hash!, input.actorUserId || '');
        if (!cotizacion.expediente) {
          failQuote(409, 'COT001_REPLAY_INCOMPLETE', 'La conversión anterior requiere revisión antes de volver a intentarla.');
        }
      }

      if (cotizacion.expediente) {
        return {
          expediente: cotizacion.expediente,
          alreadyConverted: true,
          correlationId,
          validatedAdvanceTotal: cotizacion.pagos
            .filter((payment) => payment.categoria_ingreso === 'ANTICIPO_NOTARIA' && payment.estatus === 'VALIDADO')
            .reduce((sum, payment) => sum + Number(payment.monto), 0),
        };
      }

      if (cotizacion.estado === 'CONVERTIDA_EXPEDIENTE') {
        throw new CotizacionBusinessError(
          'La cotización figura como convertida, pero no tiene expediente vinculado. Requiere revisión de integridad antes de continuar.',
          'CONVERSION_INTEGRITY_ERROR',
          409,
        );
      }

      const eligibility = evaluateConversionEligibility(cotizacion);
      if (!eligibility.eligible) {
        throw new CotizacionBusinessError(eligibility.failures.join(' '), 'CONVERSION_REQUIREMENTS_NOT_MET');
      }

      const actorId = input.actorUserId || cotizacion.user_id;
      const lawyerId = input.abogadoId || cotizacion.user_id;
      const [actor, lawyer] = await Promise.all([
        tx.user.findFirst({ where: { id: actorId, activo: true } }),
        tx.user.findFirst({ where: { id: lawyerId, activo: true } }),
      ]);
      if (!actor) throw new CotizacionBusinessError('El usuario que convierte no existe o está inactivo.', 'ACTOR_INVALID', 403);
      if (!lawyer) throw new CotizacionBusinessError('El abogado asignado no existe o está inactivo.', 'LAWYER_INVALID');

      let tipoActo;
      let applicant: { id: string; nombre_busqueda: string } | null = cotizacion.solicitante_formal;
      if (canonical) {
        if (!cotizacion.actos.length) throw new CotizacionBusinessError('La cotización no tiene actos estructurados.', 'COTIZACION_ACTS_REQUIRED', 409);
        if (cotizacion.actos.some((item) => !item.confirmed_at)) throw new CotizacionBusinessError('Confirma todos los actos al aceptar la cotización antes de convertir.', 'COTIZACION_ACTS_NOT_CONFIRMED', 409);
        if (requestedApplicant && requestedApplicant !== applicant?.id) {
          if (applicant && cotizacion.solicitante_formal?.estatus === 'ACTIVO' && !cotizacion.solicitante_formal.archived_at) {
            throw new CotizacionBusinessError('La cotización ya tiene otro solicitante formal confirmado.', 'COTIZACION_FORMAL_APPLICANT_CONFLICT', 409);
          }
          if (!input.actor?.permissions.includes('comparecientes.read')) throw new CotizacionBusinessError('No tienes permiso para vincular un compareciente como cliente.', 'COTIZACION_FORMAL_APPLICANT_DENIED', 403);
          applicant = await tx.compareciente.findFirst({ where: { id: requestedApplicant as string, organization_id: input.actorOrganizationId, archived_at: null, estatus: 'ACTIVO' }, select: { id: true, nombre_busqueda: true } });
          if (!applicant) throw new CotizacionBusinessError('El compareciente no está disponible en la Notaría.', 'COTIZACION_FORMAL_APPLICANT_INVALID', 400);
        } else if (!applicant || cotizacion.solicitante_formal?.archived_at || (cotizacion.solicitante_formal?.estatus && cotizacion.solicitante_formal.estatus !== 'ACTIVO')) {
          throw new CotizacionBusinessError('Vincula un compareciente activo como cliente antes de convertir.', 'COTIZACION_FORMAL_APPLICANT_REQUIRED', 409);
        }
        const activeActTypes = await tx.tipoActo.findMany({
          where: {
            id: { in: cotizacion.actos.map((item) => item.tipo_acto_id) },
            activo: true,
            archived_at: null,
            OR: [{ organization_id: null }, { organization_id: input.actorOrganizationId }],
          },
          select: { id: true },
        });
        const activeActIds = new Set(activeActTypes.map((item) => item.id));
        const unavailableAct = cotizacion.actos.find((item) => !activeActIds.has(item.tipo_acto_id));
        if (unavailableAct) throw new CotizacionBusinessError(
          `El acto ${unavailableAct.tipo_acto.nombre} está inactivo o no disponible para esta Notaría; no se creó ningún expediente.`,
          'TIPO_ACTO_INACTIVE', 409,
        );
        const selected = input.tipoActoId
          ? cotizacion.actos.find((item) => item.tipo_acto_id === input.tipoActoId)
          : cotizacion.actos[0];
        if (!selected) throw new CotizacionBusinessError('El acto principal debe pertenecer a los actos aceptados de la cotización.', 'TIPO_ACTO_NOT_IN_QUOTE', 400);
        tipoActo = selected.tipo_acto;
        const selections = input.solicitanteCaracterPorActo;
        const acceptedIds = new Set(cotizacion.actos.map((item) => item.id));
        if (!selections || Array.isArray(selections) || typeof selections !== 'object'
          || Object.keys(selections).length !== acceptedIds.size
          || cotizacion.actos.some((item) => !Object.prototype.hasOwnProperty.call(selections, item.id))) {
          throw new CotizacionBusinessError('Confirma la participación del solicitante formal en cada acto antes de convertir.', 'FORMAL_APPLICANT_ROLE_REQUIRED', 409);
        }
        if (Object.entries(selections).some(([id, value]) => !acceptedIds.has(id) || (value !== null && (typeof value !== 'string' || !value.trim())))) {
          throw new CotizacionBusinessError('La selección de caracteres del solicitante no es válida.', 'FORMAL_APPLICANT_ROLE_INVALID', 400);
        }
        const allowedCharacters = await tx.tipoActoCaracterCompareciente.findMany({
          where: {
            tipo_acto_id: { in: cotizacion.actos.map((item) => item.tipo_acto_id) },
            caracter: { activo: true, OR: [{ organization_id: null }, { organization_id: input.actorOrganizationId }] },
          },
          select: { tipo_acto_id: true, caracter_id: true },
        });
        if (cotizacion.actos.some((item) => {
          const selectedCharacter = selections[item.id];
          return selectedCharacter !== null && !allowedCharacters.some((candidate) => candidate.tipo_acto_id === item.tipo_acto_id && candidate.caracter_id === selectedCharacter);
        })) {
          throw new CotizacionBusinessError('El carácter seleccionado no corresponde al acto o a la Notaría.', 'FORMAL_APPLICANT_ROLE_INVALID', 409);
        }
      } else {
        tipoActo = await this.resolveTipoActo(
          tx,
          input.actorOrganizationId,
          input.tipoActoId,
          cotizacion.prospecto?.tipo_acto,
        );
      }
      if (canonical && applicant && applicant.id !== cotizacion.solicitante_formal?.id) {
        await tx.cotizacion.update({ where: { id: cotizacion.id, organization_id: input.actorOrganizationId }, data: { solicitante_formal_id: applicant.id } });
      }
      const approvedVersion = canonical
        ? await createQuoteOperationalSnapshotInTransaction(tx, {
          organizationId: input.actorOrganizationId,
          quoteId: cotizacion.id,
          actorId,
          reason: 'conversión a expediente',
        })
        : cotizacion.versiones.find((version) => version.aprobada) || cotizacion.versiones[0];
      if (!approvedVersion) throw new CotizacionBusinessError('La cotización histórica no tiene un presupuesto estructurado disponible.', 'APPROVED_VERSION_REQUIRED');

      let workflowEffectiveAt: Date | null = null;
      if (canonical) {
        if (input.confirm !== true) failQuote(400, 'COT001_CONFIRM_REQUIRED', 'Revisa y confirma la conversión antes de continuar.');
        assertQuoteVersion(input.expectedVersion, cotizacion.version_operativa);
        quoteActionResult(cotizacion.etapa_contractual, 'CONVERTIR');
        workflowEffectiveAt = quoteEffectiveAt(
          input.effectiveAt,
          new Date(),
          cotizacion.transicion_actual?.effective_at ?? null,
          true,
        );
      }

      const propertyValues = effectiveQuotePropertyValues(cotizacion, false);
      if (cotizacion.predio_principal?.archived_at) throw new CotizacionBusinessError('El inmueble vinculado está archivado. Revísalo antes de convertir.', 'QUOTE_PROPERTY_ARCHIVED', 409);
      const expediente = await new ExpedienteOpeningService(this.prisma).openInTransaction(tx, {
        tipoActoId: tipoActo.id,
        abogadoId: lawyer.id,
        actorUserId: actor.id,
        clienteAlias: quoteClientName({ ...cotizacion, solicitante_formal: applicant }) || 'Cliente',
        clienteComparecienteId: applicant?.id || null,
        notariaId: cotizacion.notaria_id,
        cotizacionId: cotizacion.id,
        valorOperacion: propertyValues.valor_operacion == null ? null : String(propertyValues.valor_operacion),
        folioSeries: input.folioSeries,
        comparecienteId: !canonical || input.solicitanteCaracterPorActo![cotizacion.actos.find((item) => item.tipo_acto_id === tipoActo.id)!.id]
          ? applicant?.id || null : null,
        caracterId: canonical ? input.solicitanteCaracterPorActo![cotizacion.actos.find((item) => item.tipo_acto_id === tipoActo.id)!.id] : null,
        proximaAccion: 'Integrar documentación y comparecientes',
        correlationId,
      });
      if (cotizacion.predio_principal_id) {
        // Carry the master, not a duplicate. No automatic act/property assignment
        // is inferred in multi-act files, and no source documents are copied.
        await tx.expedientePredio.create({ data: { organization_id: input.actorOrganizationId,
          expediente_id: expediente.id, predio_id: cotizacion.predio_principal_id, created_by: actor.id,
          idempotency_key: `QUOTE:${cotizacion.id}:PROPERTY` } });
        await tx.auditLog.create({data:{organization_id:input.actorOrganizationId,user_id:actor.id,
          accion:'INHERIT_QUOTE_PROPERTY',entidad:'Expediente',entidad_id:expediente.id,
          detalles:{cotizacion_id:cotizacion.id,predio_id:cotizacion.predio_principal_id,documents_copied:false,act_assignment_inferred:false}}});
      }
      if (canonical && cotizacion.actos.length > 1) {
        const additionalActs = cotizacion.actos.filter((item) => item.tipo_acto_id !== tipoActo.id);
        for (const quoteAct of additionalActs) {
          const additionalAct = await new ExpedienteActosService(this.prisma).createInitial(tx, {
            organizationId: input.actorOrganizationId,
            expedienteId: expediente.id,
            tipoActoId: quoteAct.tipo_acto_id,
            cotizacionId: cotizacion.id,
            actorUserId: actor.id,
            idempotencyKey: `QUOTE:${cotizacion.id}:ACT:${quoteAct.id}`,
          });
          await new ExpedienteSeguimientoService(this.prisma).materializeInTransaction(tx, {
            id: actor.id,
            organizationId: input.actorOrganizationId,
            sessionId: input.actorSessionId || correlationId,
          }, expediente.id, additionalAct.id);

          const characterId = input.solicitanteCaracterPorActo![quoteAct.id];
          if (!characterId) continue;
          await tx.expedienteCompareciente.create({ data: {
            organization_id: input.actorOrganizationId,
            expediente_id: expediente.id,
            expediente_acto_id: additionalAct.id,
            compareciente_id: applicant!.id,
            caracter_id: characterId,
            forma_comparecencia: 'PROPIO_DERECHO',
            orden_comparecencia: 1,
            es_principal: true,
            creado_por_id: actor.id,
            idempotency_key: `QUOTE:${cotizacion.id}:APPLICANT:${quoteAct.id}`,
          } });
        }
      }
      await new ExpedienteBudgetService(this.prisma).createFromQuoteInTransaction(tx, {
        actor: {
          id: actor.id,
          organizationId: input.actorOrganizationId,
          sessionId: input.actorSessionId || correlationId,
          rol: actor.rol,
          permissions: [],
        },
        expedienteId: expediente.id,
        quoteVersion: approvedVersion,
      });
      const numeroPravia = expediente.numero_pravia;

      const documentLinks = await this.collectDocuments(tx, cotizacion.id, cotizacion.prospecto_id);
      for (const documentId of documentLinks) {
        await tx.expedienteDocumento.upsert({
          where: {
            expediente_id_documento_id_tipo_vinculo: {
              expediente_id: expediente.id,
              documento_id: documentId,
              tipo_vinculo: 'Administrativo',
            },
          },
          update: { estatus: 'ACTIVO' },
          create: {
            expediente_id: expediente.id,
            documento_id: documentId,
            tipo_vinculo: 'Administrativo',
            creado_por_id: actor.id,
            estatus: 'ACTIVO',
            origen: 'COTIZACION',
            source_entity_type: 'COTIZACION',
            source_entity_id: cotizacion.id,
            source_context: 'CONVERSION_COTIZACION',
            source_key: `COTIZACION:COTIZACION:${cotizacion.id}:${documentId}:CONVERSION_COTIZACION`,
            document_version: `DOCUMENTO:${documentId}`,
            provenance: { origin: 'COTIZACION', conversion: true },
          },
        });
      }

      await tx.pago.updateMany({
        where: { cotizacion_id: cotizacion.id },
        data: { expediente_id: expediente.id },
      });
      await attachGeneratedFeeToExpediente(tx, { cotizacionId: cotizacion.id, expedienteId: expediente.id });

      if (canonical) {
        const workflowActor = input.actor ?? ({
          id: actor.id,
          email: actor.email,
          nombre: actor.nombre,
          apellido: actor.apellido,
          rol: actor.rol,
          sessionId: input.actorSessionId || correlationId,
          organizationId: input.actorOrganizationId,
          membershipId: '',
          scope: 'GLOBAL',
          permissions: [],
          requiresPasswordChange: false,
        } as Actor);
        await recordQuoteTransitionInTransaction(tx, {
          actor: workflowActor,
          quote: cotizacion,
          action: 'CONVERTIR',
          next: quoteActionResult(cotizacion.etapa_contractual, 'CONVERTIR').next,
          changesStage: true,
          effectiveAt: workflowEffectiveAt!,
          recordedAt: new Date(),
          key: key!,
          hash: hash!,
          quoteVersionId: approvedVersion.id,
          evidence: { expedienteId: expediente.id, numeroPravia, source: 'COT-001',
            quoteActIds: cotizacion.actos.map((item) => item.id), formalApplicantId: applicant?.id || null },
        });
      } else {
        await tx.cotizacion.update({
          where: { id: cotizacion.id },
          data: { estado: 'CONVERTIDA_EXPEDIENTE', fecha_conversion_expediente: new Date() },
        });
      }
      if (cotizacion.prospecto_id) {
        await tx.prospecto.update({
          where: { id: cotizacion.prospecto_id },
          data: { estado: 'ACEPTADO' },
        });
      }

      await tx.expedienteActividad.create({
        data: {
          organization_id: input.actorOrganizationId,
          expediente_id: expediente.id,
          usuario_id: actor.id,
          tipo: 'AUDITORIA',
          titulo: 'Conversión desde cotización aceptada',
          descripcion: canonical
            ? `Expediente ${numeroPravia} creado desde la cotización aceptada. Se vincularon ${documentLinks.size} documento(s) sin duplicar archivos.`
            : `Expediente ${numeroPravia} creado con anticipo validado por ${eligibility.validatedAdvanceTotal.toLocaleString('es-MX', { style: 'currency', currency: 'MXN' })}. Se vincularon ${documentLinks.size} documento(s) sin duplicar archivos.`,
          metadatos: {
            cotizacion_id: cotizacion.id,
            anticipo_validado: eligibility.validatedAdvanceTotal,
            correlation_id: correlationId,
          },
        },
      });
      if (!canonical) await tx.auditLog.create({
        data: {
          user_id: actor.id,
          accion: 'CONVERT_TO_EXPEDIENTE',
          entidad: 'Cotizacion',
          entidad_id: cotizacion.id,
          valores_anteriores: { estado: cotizacion.estado },
          valores_nuevos: { estado: 'CONVERTIDA_EXPEDIENTE', expediente_id: expediente.id, numero_pravia: numeroPravia },
          correlation_id: correlationId,
          detalles: { anticipo_validado: eligibility.validatedAdvanceTotal, documentos_vinculados: documentLinks.size },
        },
      });
      await tx.domainEventOutbox.create({
        data: {
          event_type: 'CotizacionConvertidaAExpediente',
          aggregate_type: 'Cotizacion',
          aggregate_id: cotizacion.id,
          actor_user_id: actor.id,
          correlation_id: correlationId,
          payload: {
            expediente_id: expediente.id,
            numero_pravia: numeroPravia,
            anticipo_validado: eligibility.validatedAdvanceTotal,
          },
        },
      });

      return { expediente, alreadyConverted: false, correlationId, validatedAdvanceTotal: eligibility.validatedAdvanceTotal };
    }, { timeout: 20_000 });
    // All conversion callers share this post-commit hook, including chat.
    if (input.actor) result.ficha_expediente = await new CaseSheetService(this.prisma).automatic(input.actor, result.expediente.id, `auto:${input.cotizacionId}`);
    return result;
  }

  private async resolveTipoActo(
    tx: Prisma.TransactionClient,
    organizationId: string,
    requestedId?: string,
    prospectTypeName?: string | null,
  ) {
    const visibleAct = {
      activo: true,
      archived_at: null,
      OR: [{ organization_id: null }, { organization_id: organizationId }],
    } satisfies Prisma.TipoActoWhereInput;
    if (requestedId) {
      const requested = await tx.tipoActo.findFirst({ where: { id: requestedId, ...visibleAct } });
      if (requested) return requested;
      throw new CotizacionBusinessError('El tipo de acto seleccionado no existe o está inactivo.', 'TIPO_ACTO_INVALID');
    }
    if (prospectTypeName?.trim()) {
      const prospectName = prospectTypeName.trim();
      const exactMatch = await tx.tipoActo.findFirst({
        where: { ...visibleAct, nombre: { equals: prospectName, mode: 'insensitive' } },
        orderBy: { nombre: 'asc' },
      });
      if (exactMatch) return exactMatch;

      const normalizedProspect = this.normalizeActName(prospectName);
      const significantWord = prospectName
        .split(/\s+/)
        .find((word) => {
          const token = this.normalizeActName(word);
          return token.length >= 4 && !['general', 'especificado', 'acto'].includes(token);
        });
      if (significantWord) {
        const candidates = await tx.tipoActo.findMany({
          where: { ...visibleAct, nombre: { contains: significantWord, mode: 'insensitive' } },
          orderBy: { nombre: 'asc' },
          take: 5,
        });
        const compatible = candidates.filter((candidate) => {
          const normalizedCandidate = this.normalizeActName(candidate.nombre);
          return normalizedCandidate.includes(normalizedProspect)
            || normalizedProspect.includes(normalizedCandidate)
            || normalizedCandidate.split(' ')[0] === normalizedProspect.split(' ')[0];
        });
        if (compatible.length === 1) return compatible[0];
        if (compatible.length > 1) {
          throw new CotizacionBusinessError(
            'El tipo de acto del prospecto coincide con más de un catálogo. Selecciona el tipo exacto antes de convertir.',
            'TIPO_ACTO_AMBIGUOUS',
          );
        }
      }
    }
    throw new CotizacionBusinessError(
      'Selecciona un tipo de acto válido antes de convertir la cotización.',
      'TIPO_ACTO_REQUIRED',
    );
  }

  private normalizeActName(value: string) {
    return value
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLocaleLowerCase('es-MX')
      .replace(/[^a-z0-9]+/g, ' ')
      .trim();
  }

  private async collectDocuments(tx: Prisma.TransactionClient, cotizacionId: string, prospectoId?: string | null) {
    const [prospectDocuments, prospectLinks, quoteDocuments, quoteLinks] = await Promise.all([
      prospectoId ? tx.documento.findMany({ where: { prospecto_id: prospectoId }, select: { id: true } }) : [],
      prospectoId ? tx.prospectoDocumento.findMany({ where: { prospecto_id: prospectoId, estatus: 'ACTIVO' }, select: { documento_id: true } }) : [],
      tx.documento.findMany({ where: { cotizacion_id: cotizacionId }, select: { id: true } }),
      tx.cotizacionDocumento.findMany({ where: { cotizacion_id: cotizacionId, estatus: 'ACTIVO' }, select: { documento_id: true } }),
    ]);
    return new Set([
      ...prospectDocuments.map((document) => document.id),
      ...prospectLinks.map((link) => link.documento_id),
      ...quoteDocuments.map((document) => document.id),
      ...quoteLinks.map((link) => link.documento_id),
    ]);
  }
}

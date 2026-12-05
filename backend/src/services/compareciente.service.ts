import {holdCorporateState} from '../domain/corporatePageReview';
import { Prisma, PrismaClient, TipoPersona, TipoDocumentoCompareciente } from '@prisma/client';
import type { Request } from 'express';
import * as crypto from 'crypto';
import { validateCurp, validateOptionalDate, validateRfc } from '../domain/mexicanIdentity';
import { consolidateExtractedFields } from '../domain/documentExtraction';
import { consolidatePartyDocuments, documentedPartyName, partyDocumentSources, resolvePartyAddresses } from '../domain/partyDocumentPolicy';
import { generatedOriginNotice, independentPartyEvidence, isPraviaGeneratedPartyEvidence } from './partyDocumentIndependence';
import { classifyPartyDocument, occupiedPartyDocumentError, partyDocumentCategory, partyClassificationPlan, partyDocumentSingleSlot } from '../domain/partyDocumentClassification';
import { cotejarIneCurp } from '../domain/ineCurpCotejo';
import { extraerMultiplesDocumentos, missingApplicableComparecienteFields, type DocumentoParaExtraccion } from './openaiDocument.service';
import { requireActorContext } from '../auth/actorContext';
import { ComplianceDocumentService } from './complianceDocument.service';
import { enqueueComparecienteCreatedTx, loadScreeningIdentity, queueMasterScreeningTx } from './complianceScreening.service';
import { screeningIdentityFingerprint } from '../domain/complianceScreening';
import { normalizeOperationalText, optionalOperationalText, preserveFormatText } from '../utils/operationalText';
import { assertDocumentarySourceScope, DocumentarySourceError, verifyDocumentaryBytes } from '../domain/documentarySource';

type IdentityState = 'VERIFICADA' | 'PENDIENTE' | 'OBSERVACION';
type HealthState = 'COMPLETO' | 'PENDIENTE' | 'OBSERVACION' | 'NO_APLICA' | 'NO_CONFIGURADO';
type ComparecienteActor = NonNullable<Request['user']>;

function extractionCorrelationId(operationId: string): string {
  const bytes = crypto.createHash('sha256').update(operationId).digest().subarray(0, 16);
  bytes[6] = (bytes[6] & 0x0f) | 0x50;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = bytes.toString('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const VERIFIED_IDENTIFICATION = {
  archived_at: null,
  validado_at: { not: null },
  estatus: { in: ['VIGENTE', 'POR_VENCER'] },
} as const;

const OBSERVED_IDENTIFICATION = {
  archived_at: null,
  estatus: { in: ['VENCIDO', 'RECHAZADO'] },
} as const;

function newestDate(values: Array<Date | string | null | undefined>, fallback: Date | string | null | undefined) {
  return values.reduce<Date>((latest, value) => {
    const candidate = value ? new Date(value) : latest;
    return candidate.getTime() > latest.getTime() ? candidate : latest;
  }, fallback ? new Date(fallback) : new Date(0));
}

function identityState(record: any): IdentityState {
  if (record.identificaciones?.some((item: any) => item.validado_at && ['VIGENTE', 'POR_VENCER'].includes(item.estatus))) return 'VERIFICADA';
  if (record.identificaciones?.some((item: any) => ['VENCIDO', 'RECHAZADO'].includes(item.estatus)) || record.datosFuente?.some((item: any) => item.estado === 'EN_CONFLICTO')) return 'OBSERVACION';
  return 'PENDIENTE';
}

function complianceState(record: any): HealthState {
  const reviews = (record.expedientes || []).flatMap((link: any) => link.expediente?.complianceReviews || []);
  if (!reviews.length) return 'NO_CONFIGURADO';
  if (reviews.some((review: any) => review.estatus === 'REQUIERE_AJUSTES')) return 'OBSERVACION';
  if (reviews.some((review: any) => review.estatus === 'CONFIRMADO')) return 'COMPLETO';
  return 'PENDIENTE';
}

function normalizedComparableValue(value: unknown): string {
  return String(value ?? '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLocaleUpperCase('es-MX');
}

function submittedWorkspaceValue(dto: Record<string, any>, field: string): unknown {
  if (Object.prototype.hasOwnProperty.call(dto, field)) return dto[field];

  const addressMatch = field.match(/^dom_(particular|fiscal|social)_(.+)$/);
  if (addressMatch) {
    const [, kind, rawKey] = addressMatch;
    const keyAliases: Record<string, string> = {
      cp: 'codigo_postal',
      ciudad: 'localidad',
      numero_exterior: 'exterior',
      numero_interior: 'interior',
    };
    const key = keyAliases[rawKey] || rawKey;
    return dto[`domicilio_${kind}`]?.[key];
  }

  const identificationAliases: Record<string, string> = {
    folio_identificacion: 'numero',
    tipo_identificacion: 'tipo_identificacion',
    autoridad_emisora: 'autoridad_emisora',
    pais_emisor: 'pais_emisor',
    fecha_expedicion_identificacion: 'fecha_expedicion',
    fecha_vencimiento_identificacion: 'fecha_vencimiento',
  };
  const identificationKey = identificationAliases[field];
  return identificationKey ? dto.identificacion?.[identificationKey] : undefined;
}

function validationFingerprint(record: any): string {
  const material = {
    tipo_persona: record.tipo_persona,
    nombre_busqueda: record.nombre_busqueda,
    persona_fisica: record.personaFisica ? {
      nombre: record.personaFisica.nombre,
      apellido_paterno: record.personaFisica.apellido_paterno,
      apellido_materno: record.personaFisica.apellido_materno,
      rfc: record.personaFisica.rfc,
      curp: record.personaFisica.curp,
      sexo: record.personaFisica.sexo,
      fecha_nacimiento: record.personaFisica.fecha_nacimiento,
      lugar_nacimiento: record.personaFisica.lugar_nacimiento,
      pais_nacimiento: record.personaFisica.pais_nacimiento,
      nacionalidad: record.personaFisica.nacionalidad,
      estado_civil: record.personaFisica.estado_civil,
      regimen_matrimonial: record.personaFisica.regimen_matrimonial,
      ocupacion: record.personaFisica.ocupacion,
      actividad_economica: record.personaFisica.actividad_economica,
      giro: record.personaFisica.giro,
      pep_estado: record.personaFisica.pep_estado,
      relacion_pep: record.personaFisica.relacion_pep,
    } : null,
    persona_moral: record.personaMoral ? {
      razon_social: record.personaMoral.razon_social,
      nombre_comercial: record.personaMoral.nombre_comercial,
      tipo_societario: record.personaMoral.tipo_societario,
      actividad_economica: record.personaMoral.actividad_economica,
      giro: record.personaMoral.giro,
      admision_extranjeros: record.personaMoral.admision_extranjeros,
      rfc: record.personaMoral.rfc,
      nacionalidad: record.personaMoral.nacionalidad,
      fecha_constitucion: record.personaMoral.fecha_constitucion,
      duracion: record.personaMoral.duracion,
      folio_mercantil: record.personaMoral.folio_mercantil,
      objeto_social_resumido: record.personaMoral.objeto_social_resumido,
      estatus_societario: record.personaMoral.estatus_societario,
    } : null,
    domicilios: (record.domicilios || []).map((item: any) => ({
      tipo: item.tipo, pais: item.pais, estado: item.estado, municipio: item.municipio,
      localidad: item.localidad, colonia: item.colonia, calle: item.calle,
      exterior: item.exterior, interior: item.interior, codigo_postal: item.codigo_postal,
    })).sort((a: any, b: any) => String(a.tipo).localeCompare(String(b.tipo))),
    contactos: (record.contactos || []).map((item: any) => ({ tipo: item.tipo, valor: item.valor, principal: item.principal }))
      .sort((a: any, b: any) => `${a.tipo}:${a.valor}`.localeCompare(`${b.tipo}:${b.valor}`)),
    identificaciones: (record.identificaciones || []).map((item: any) => ({
      tipo_identificacion: item.tipo_identificacion, numero: item.numero,
      autoridad_emisora: item.autoridad_emisora, pais_emisor: item.pais_emisor,
      fecha_expedicion: item.fecha_expedicion, fecha_vencimiento: item.fecha_vencimiento,
    })).sort((a: any, b: any) => `${a.tipo_identificacion}:${a.numero}`.localeCompare(`${b.tipo_identificacion}:${b.numero}`)),
  };
  return crypto.createHash('sha256').update(JSON.stringify(material)).digest('hex');
}

export class ComparecienteService {
  private prisma: PrismaClient;

  constructor(prisma: PrismaClient) {
    this.prisma = prisma;
  }

  /**
   * Helper para normalizar cadenas de búsqueda
   */
  private normalizeSearchString(text: string): string {
    return text
      .trim()
      .toUpperCase()
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '');
  }

  private uppercase(value?: unknown): string | null {
    return optionalOperationalText(value);
  }

  private operationalAddress(value: any) {
    const input = value || {};
    return {
      pais: optionalOperationalText(input.pais || 'México', 120),
      estado: optionalOperationalText(input.estado, 180),
      municipio: optionalOperationalText(input.municipio, 180),
      localidad: optionalOperationalText(input.localidad, 180),
      colonia: optionalOperationalText(input.colonia, 240),
      calle: optionalOperationalText(input.calle, 300),
      exterior: optionalOperationalText(input.exterior, 80),
      interior: optionalOperationalText(input.interior, 80),
      codigo_postal: preserveFormatText(input.codigo_postal, 20) || null,
      referencia: optionalOperationalText(input.referencia, 500),
    };
  }

  /**
   * Búsqueda general y duplicados
   */
  public async buscarDuplicados(query: { rfc?: string; curp?: string; nombre?: string; correo?: string; telefono?: string; accessWhere?: Record<string, unknown> }) {
    const cleanRfc = query.rfc?.trim().toUpperCase();
    const cleanCurp = query.curp?.trim().toUpperCase();
    const cleanNombre = query.nombre?.trim() ? this.normalizeSearchString(query.nombre) : '';
    const cleanCorreo = query.correo?.trim().toLowerCase();
    const telefonoOriginal = query.telefono?.trim();
    const cleanTelefono = telefonoOriginal?.replace(/\D/g, '');
    const matchers: any[] = [];
    if (cleanCurp) matchers.push({ personaFisica: { curp: { equals: cleanCurp, mode: 'insensitive' } } });
    if (cleanRfc) matchers.push({ OR: [{ personaFisica: { rfc: { equals: cleanRfc, mode: 'insensitive' } } }, { personaMoral: { rfc: { equals: cleanRfc, mode: 'insensitive' } } }] });
    if (cleanNombre) matchers.push({ nombre_busqueda: { contains: cleanNombre, mode: 'insensitive' } });
    if (cleanCorreo) matchers.push({ contactos: { some: { archived_at: null, activo: true, tipo: 'CORREO', valor: { equals: cleanCorreo, mode: 'insensitive' } } } });
    if (cleanTelefono) matchers.push({ contactos: { some: { archived_at: null, activo: true, tipo: { in: ['TELEFONO', 'WHATSAPP', 'ALTERNO'] }, valor: { contains: telefonoOriginal } } } });
    if (!matchers.length) return [];

    const candidates = await this.prisma.compareciente.findMany({
      where: {
        archived_at: null,
        AND: [
          ...(query.accessWhere && Object.keys(query.accessWhere).length ? [query.accessWhere] : []),
          { OR: matchers },
        ],
      },
      select: {
        id: true, tipo_persona: true, nombre_busqueda: true, updated_at: true,
        personaFisica: { select: { nombre_completo_calculado: true, rfc: true, curp: true } },
        personaMoral: { select: { razon_social: true, rfc: true } },
        contactos: { where: { archived_at: null, activo: true }, select: { tipo: true, valor: true } },
      },
      orderBy: { updated_at: 'desc' },
      take: 10,
    });

    return candidates.map((candidate) => {
      const reasons: string[] = [];
      if (cleanCurp && candidate.personaFisica?.curp?.toUpperCase() === cleanCurp) reasons.push('CURP_EXACTA');
      const candidateRfc = candidate.personaFisica?.rfc || candidate.personaMoral?.rfc;
      if (cleanRfc && candidateRfc?.toUpperCase() === cleanRfc) reasons.push('RFC_EXACTO');
      if (cleanCorreo && candidate.contactos.some((contact) => contact.tipo === 'CORREO' && contact.valor.toLowerCase() === cleanCorreo)) reasons.push('CORREO_EXACTO');
      if (cleanTelefono && candidate.contactos.some((contact) => contact.valor.replace(/\D/g, '').includes(cleanTelefono))) reasons.push('TELEFONO_COINCIDENTE');
      if (cleanNombre && candidate.nombre_busqueda.includes(cleanNombre)) reasons.push('NOMBRE_SIMILAR');
      const blocking = reasons.some((reason) => ['CURP_EXACTA', 'RFC_EXACTO'].includes(reason));
      return {
        id: candidate.id,
        tipo_persona: candidate.tipo_persona,
        nombre: candidate.personaFisica?.nombre_completo_calculado || candidate.personaMoral?.razon_social || candidate.nombre_busqueda,
        rfc: candidateRfc || null,
        curp: candidate.personaFisica?.curp || null,
        razones: reasons,
        bloqueo_alta: blocking,
        updated_at: candidate.updated_at,
      };
    });
  }

  /**
   * Listado maestro con filtros y paginación
   */
  public async listarMaster(params: {
    tipo_persona?: TipoPersona;
    search?: string;
    page?: number;
    limit?: number;
    actualizacion?: 'HOY' | '7_DIAS' | '30_DIAS';
    sort?: string;
    accessWhere?: Record<string, unknown>;
  }) {
    const page = Math.max(1, params.page || 1);
    const limit = Math.min(100, Math.max(1, params.limit || 25));
    const skip = (page - 1) * limit;

    const whereClause: any = {
      archived_at: null,
      ...(params.accessWhere && Object.keys(params.accessWhere).length ? { AND: [params.accessWhere] } : {}),
    };

    if (params.tipo_persona) {
      whereClause.tipo_persona = params.tipo_persona;
    }

    if (params.search && params.search.trim().length > 0) {
      const cleanSearch = this.normalizeSearchString(params.search);
      whereClause.OR = [
        { nombre_busqueda: { contains: cleanSearch, mode: 'insensitive' } },
        { personaFisica: { curp: { contains: cleanSearch, mode: 'insensitive' } } },
        { personaFisica: { rfc: { contains: cleanSearch, mode: 'insensitive' } } },
        { personaMoral: { rfc: { contains: cleanSearch, mode: 'insensitive' } } },
        { contactos: { some: { archived_at: null, activo: true, valor: { contains: params.search.trim(), mode: 'insensitive' } } } }
      ];
    }

    if (params.actualizacion) {
      const days = params.actualizacion === 'HOY' ? 1 : params.actualizacion === '7_DIAS' ? 7 : 30;
      whereClause.updated_at = { gte: new Date(Date.now() - days * 86_400_000) };
    }

    const baseWhere: any = { archived_at: null, ...(params.accessWhere && Object.keys(params.accessWhere).length ? { AND: [params.accessWhere] } : {}) };
    const [total, data, totalScoped, physical, legal] = await Promise.all([
      this.prisma.compareciente.count({ where: whereClause }),
      this.prisma.compareciente.findMany({
        where: whereClause,
        select: {
          id: true, tipo_persona: true, nombre_busqueda: true, estatus: true, created_at: true, updated_at: true,
          personaFisica: { select: { nombre_completo_calculado: true, rfc: true, curp: true, updated_at: true, pep_estado: true } },
          personaMoral: { select: { razon_social: true, nombre_comercial: true, rfc: true, updated_at: true } },
          identificaciones: { where: { archived_at: null }, select: { estatus: true, validado_at: true, updated_at: true } },
          datosFuente: { where: { archived_at: null, estado: 'EN_CONFLICTO' }, select: { estado: true, updated_at: true } },
          documentos: { where: { archived_at: null, estatus: 'ACTIVO' }, select: { updated_at: true, documento: { select: { fecha_carga: true, estatus: true } } } },
          expedientes: { where: { archived_at: null, estatus: 'ACTIVO' }, select: { updated_at: true, expediente: { select: { complianceReviews: { orderBy: { updated_at: 'desc' }, take: 1, select: { estatus: true, updated_at: true } } } } } },
        },
        orderBy: params.sort?.startsWith('nombre')
          ? { nombre_busqueda: params.sort.endsWith(':desc') ? 'desc' : 'asc' }
          : { updated_at: params.sort?.endsWith(':asc') ? 'asc' : 'desc' },
        skip,
        take: limit,
      }),
      this.prisma.compareciente.count({ where: baseWhere }),
      this.prisma.compareciente.count({ where: { ...baseWhere, tipo_persona: 'FISICA' } }),
      this.prisma.compareciente.count({ where: { ...baseWhere, tipo_persona: 'MORAL' } }),
    ]);

    const rows = data.map((record: any) => {
      const lastMaterialUpdate = newestDate([
        record.updated_at, record.personaFisica?.updated_at, record.personaMoral?.updated_at,
        ...record.identificaciones.map((item: any) => item.updated_at),
        ...record.datosFuente.map((item: any) => item.updated_at),
        ...record.documentos.flatMap((item: any) => [item.updated_at, item.documento.fecha_carga]),
        ...record.expedientes.map((item: any) => item.updated_at),
      ], record.updated_at || record.created_at);
      return {
        id: record.id,
        tipo_persona: record.tipo_persona,
        nombre: record.personaFisica?.nombre_completo_calculado || record.personaMoral?.razon_social || record.nombre_busqueda,
        rfc: record.personaFisica?.rfc || record.personaMoral?.rfc || null,
        curp: record.personaFisica?.curp || null,
        expedientes_vinculados: record.expedientes.length,
        documentos: { total: record.documentos.length },
        updated_at: lastMaterialUpdate.toISOString(),
      };
    });

    return {
      data: rows,
      metrics: { total: totalScoped, physical, legal },
      meta: {
        total,
        page,
        limit,
        pageSize: limit,
        totalPages: Math.max(1, Math.ceil(total / limit)),
        hasPreviousPage: page > 1,
        hasNextPage: page * limit < total,
      },
      definitions: { documents: 'Documentos activos vinculados al compareciente.', materialUpdate: 'Última modificación material disponible.' },
    };
  }

  /**
   * Obtener detalle completo de Compareciente Maestra
   */
  public async obtenerPorId(id: string) {
    const compareciente = await this.prisma.compareciente.findUnique({
      where: { id },
      include: {
        creado_por: { select: { id: true, nombre: true, apellido: true } },
        personaFisica: {
          include: {
            matrimoniosComoPersona1: {
              where: { vigente: true, archived_at: null },
              include: { persona2: { include: { compareciente: true } } }
            },
            matrimoniosComoPersona2: {
              where: { vigente: true, archived_at: null },
              include: { persona1: { include: { compareciente: true } } }
            }
          }
        },
        personaMoral: {
          include: {
            instrumentos: { where: { archived_at: null }, include: { documentoSoporte: { select: { id: true, nombre_original: true, estatus: true } }, validado_por: { select: { id: true, nombre: true, apellido: true } } } },
            representantes: {
              where: { vigente: true, archived_at: null },
              include: {
                representantePersonaFisica: { include: { compareciente: true } },
                caracterRepresentacion: true,
                instrumento: true
              }
            }
          }
        },
        domicilios: { where: { archived_at: null }, include: { documentoComprobante: { select: { id: true, nombre_original: true, estatus: true } } } },
        contactos: { where: { archived_at: null } },
        identificaciones: { where: { archived_at: null }, include: { documento: { select: { id: true, nombre_original: true, estatus: true } }, validado_por: { select: { id: true, nombre: true, apellido: true } } } },
        aliases: { where: { activo: true, archived_at: null }, orderBy: [{ principal: 'desc' }, { created_at: 'asc' }] },
        actividadesEconomicas: {
          where: { vigente: true },
          include: { actividad: true },
          orderBy: [{ principal: 'desc' }, { created_at: 'asc' }],
        },
        documentos: {
          where: { archived_at: null, estatus: 'ACTIVO' },
          include: {
            documento: { select: { id: true, nombre_original: true, tipo: true, categoria: true, mime_type: true, size_bytes: true, fecha_carga: true, fecha_emision: true, fecha_vigencia: true, observaciones: true, estatus: true, subido_por: { select: { nombre: true, apellido: true } } } },
            validado_por: { select: { id: true, nombre: true, apellido: true } },
          }
        },
        datosFuente: {
          where: { archived_at: null },
          include: { documento: { select: { id: true, nombre_original: true, tipo: true, estatus: true } }, confirmado_por: { select: { id: true, nombre: true, apellido: true } } },
          orderBy: { updated_at: 'desc' },
        },
        expedientes: {
          where: { archived_at: null, estatus: 'ACTIVO' },
          include: {
            expediente: {
              select: {
                id: true, numero_pravia: true, numero_notaria: true, cliente_alias: true, estatus: true, etapa_actual_nombre: true, updated_at: true,
                actos: { where: { estatus: 'ACTIVO', removed_at: null }, select: { id: true, tipo_acto: { select: { id: true, nombre: true } } }, orderBy: { created_at: 'asc' } },
                notaria: { select: { id: true, nombre: true, numero_notaria: true } },
                abogado: { select: { id: true, nombre: true, apellido: true } },
                complianceReviews: {
                  orderBy: { updated_at: 'desc' },
                  take: 1,
                  select: { id: true, tipo: true, estatus: true, resultado_json: true, explicacion: true, rule_version_snapshot: true, revisado_at: true, updated_at: true },
                },
              },
            },
            caracter: true
          }
        },
        representacionesComoRepresentante: { include: { expediente: { select: { id: true, numero_pravia: true, estatus: true } }, representado: { select: { id: true, nombre_busqueda: true } }, caracterRepresentacion: true, instrumento: true } },
        representacionesComoRepresentado: { include: { expediente: { select: { id: true, numero_pravia: true, estatus: true } }, representante: { select: { id: true, nombre_busqueda: true } }, caracterRepresentacion: true, instrumento: true } },
      }
    });

    if (!compareciente || compareciente.archived_at) {
      throw new Error(`Compareciente con ID '${id}' no fue encontrado o está archivado.`);
    }

    const audit = await this.prisma.auditLog.findMany({
      where: { entidad_id: id },
      include: { usuario: { select: { id: true, nombre: true, apellido: true } } },
      orderBy: { created_at: 'desc' },
      take: 100,
    });
    const currentIdentity = identityState(compareciente);
    const currentCompliance = complianceState(compareciente);
    const activeAddresses = compareciente.domicilios.filter((item) => item.vigente);
    const addressConflict = compareciente.datosFuente.some((item) => item.estado === 'EN_CONFLICTO' && /DOMICILIO|CALLE|COLONIA|CODIGO_POSTAL|MUNICIPIO|ESTADO/i.test(item.campo));
    const currentRepresentatives = compareciente.personaMoral?.representantes || [];
    const representationState: HealthState = compareciente.tipo_persona === 'FISICA'
      ? 'NO_APLICA'
      : !currentRepresentatives.length
        ? 'PENDIENTE'
        : currentRepresentatives.some((item) => item.fecha_fin && item.fecha_fin < new Date())
          ? 'OBSERVACION'
          : currentRepresentatives.every((item) => item.instrumento_id || item.documento_soporte_id)
            ? 'COMPLETO'
            : 'PENDIENTE';
    const activeDocuments = compareciente.documentos;
    const documentState: HealthState = activeDocuments.some((item) => ['VENCIDO', 'RECHAZADO'].includes(item.documento.estatus))
      ? 'OBSERVACION'
      : activeDocuments.length
        ? 'COMPLETO'
        : 'PENDIENTE';
    const rfc = compareciente.personaFisica?.rfc || compareciente.personaMoral?.rfc;
    const lastMaterialUpdate = newestDate([
      compareciente.updated_at,
      compareciente.personaFisica?.updated_at,
      compareciente.personaMoral?.updated_at,
      ...compareciente.domicilios.map((item) => item.updated_at),
      ...compareciente.contactos.map((item) => item.updated_at),
      ...compareciente.identificaciones.map((item) => item.updated_at),
      ...compareciente.documentos.flatMap((item) => [item.updated_at, item.documento.fecha_carga]),
      ...compareciente.datosFuente.map((item) => item.updated_at),
      ...compareciente.expedientes.map((item) => item.updated_at),
    ], compareciente.updated_at || compareciente.created_at);

    return {
      ...compareciente,
      expedientes: compareciente.expedientes.map((link) => ({ ...link, expediente: { ...link.expediente, tipo_acto: link.expediente.actos[0]?.tipo_acto || null } })),
      nombre: compareciente.personaFisica?.nombre_completo_calculado || compareciente.personaMoral?.razon_social || compareciente.nombre_busqueda,
      rfc: rfc || null,
      curp: compareciente.personaFisica?.curp || null,
      identidad: currentIdentity,
      cumplimiento: currentCompliance,
      updated_at_material: lastMaterialUpdate.toISOString(),
      health: [
        { key: 'IDENTIDAD', label: 'Identidad', state: currentIdentity === 'VERIFICADA' ? 'COMPLETO' : currentIdentity },
        { key: 'FISCAL', label: 'Fiscal', state: rfc ? 'COMPLETO' : 'PENDIENTE' },
        { key: 'DOMICILIO', label: 'Domicilio', state: addressConflict ? 'OBSERVACION' : activeAddresses.some((item) => item.comprobado) ? 'COMPLETO' : 'PENDIENTE' },
        { key: 'REPRESENTACION', label: 'Representación', state: representationState },
        { key: 'CUMPLIMIENTO', label: 'Cumplimiento', state: currentCompliance },
        { key: 'DOCUMENTOS', label: 'Documentos', state: documentState },
      ],
      complianceSnapshots: compareciente.expedientes.flatMap((link) => link.expediente.complianceReviews.map((review) => ({ ...review, expediente: { id: link.expediente.id, numero_pravia: link.expediente.numero_pravia } }))),
      actividad: audit,
      capabilities: {
        canUploadDocuments: true,
        canArchive: compareciente.estatus === 'ACTIVO',
        allowsSoftDuplicateOverride: true,
        blocksExactIdentityDuplicate: true,
      },
    };
  }

  /**
   * Crear Persona Física en transacción inmutable
   */
  public async crearPersonaFisica(dto: {
    nombre: string;
    apellido_paterno?: string;
    apellido_materno?: string;
    sexo?: any;
    fecha_nacimiento?: string;
    lugar_nacimiento?: string;
    pais_nacimiento?: string;
    nacionalidad?: string;
    curp?: string;
    rfc?: string;
    estado_civil?: any;
    regimen_matrimonial?: any;
    ocupacion?: string;
    escolaridad?: string;
    actividad_economica?: string;
    giro?: string;
    pep_estado?: 'PENDIENTE' | 'SI' | 'NO';
    relacion_pep?: string;
    aliases?: string[];
    domicilio_principal?: any;
    contacto_principal?: any;
    identificacion_principal?: any;
    domicilio_fiscal?: any;
    telefono?: string;
    correo?: string;
    observaciones?: string;
    creado_por_id: string;
  }, transaction?: Prisma.TransactionClient, operationId?: string) {
    const cleanName = this.uppercase(dto.nombre) || '';
    const cleanFirstSurname = this.uppercase(dto.apellido_paterno);
    const cleanSecondSurname = this.uppercase(dto.apellido_materno);
    const nombreCompleto = [cleanName, cleanFirstSurname, cleanSecondSurname]
      .filter(Boolean)
      .join(' ')
      .trim();

    const nombreBusqueda = this.normalizeSearchString(nombreCompleto);
    if (!nombreBusqueda) throw new Error('El nombre de la persona física es obligatorio.');
    const cleanCurp = validateCurp(dto.curp);
    const cleanRfc = validateRfc(dto.rfc, 'FISICA');
    const birthDate = validateOptionalDate(dto.fecha_nacimiento, 'La fecha de nacimiento');

    const create = async (tx: Prisma.TransactionClient) => {
      const stableId=operationId?extractionCorrelationId(`party-create:${requireActorContext().organizationId}:${dto.creado_por_id}:${operationId}`):undefined;
      if(stableId){
        await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:party-create:${stableId}`}))`);
        const previous=await tx.compareciente.findFirst({where:{id:stableId,organization_id:requireActorContext().organizationId},include:{personaFisica:true}});
        if(previous){
          if(previous.archived_at||previous.nombre_busqueda!==nombreBusqueda||!previous.personaFisica) throw Object.assign(new Error('La operación de alta ya existe con otros datos.'),{code:'PARTY_CREATE_IDEMPOTENCY_CONFLICT'});
          const {personaFisica,...compareciente}=previous;return {compareciente,personaFisica};
        }
      }
      const identityKey = cleanCurp || cleanRfc || nombreBusqueda;
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:compareciente:${identityKey}`}))`);
      const duplicate = await tx.personaFisica.findFirst({
        where: {
          archived_at: null,
          OR: [
            ...(cleanCurp ? [{ curp: { equals: cleanCurp, mode: 'insensitive' as const } }] : []),
            ...(cleanRfc ? [{ rfc: { equals: cleanRfc, mode: 'insensitive' as const } }] : []),
          ],
        },
        select: { compareciente_id: true },
      });
      if (duplicate) {
        throw new Error(`Ya existe una persona física con la misma ${cleanCurp ? 'CURP' : 'RFC'} (${duplicate.compareciente_id}).`);
      }

      // 1. Crear cabecera compareciente
      const compareciente = await tx.compareciente.create({
        data: {
          ...(stableId?{id:stableId}:{}),
          tipo_persona: TipoPersona.FISICA,
          nombre_busqueda: nombreBusqueda,
          observaciones: optionalOperationalText(dto.observaciones),
          creado_por_id: dto.creado_por_id
        }
      });

      // 2. Crear subperfil persona_fisica
      const personaFisica = await tx.personaFisica.create({
        data: {
          compareciente_id: compareciente.id,
          nombre: cleanName,
          apellido_paterno: cleanFirstSurname,
          apellido_materno: cleanSecondSurname,
          nombre_completo_calculado: nombreCompleto,
          sexo: dto.sexo,
          fecha_nacimiento: birthDate,
          lugar_nacimiento: optionalOperationalText(dto.lugar_nacimiento, 240),
          pais_nacimiento: optionalOperationalText(dto.pais_nacimiento, 120),
          nacionalidad: normalizeOperationalText(dto.nacionalidad || 'Mexicana', 120),
          curp: cleanCurp,
          rfc: cleanRfc,
          estado_civil: dto.estado_civil,
          regimen_matrimonial: dto.regimen_matrimonial,
          ocupacion: optionalOperationalText(dto.ocupacion, 240),
          escolaridad: optionalOperationalText(dto.escolaridad, 240),
          actividad_economica: selectedPartyOption('actividad_economica',dto.actividad_economica),
          giro: selectedPartyOption('giro',dto.giro),
          pep: dto.pep_estado === 'SI',
          pep_estado: dto.pep_estado || 'PENDIENTE',
          relacion_pep: dto.pep_estado === 'SI' ? optionalOperationalText(dto.relacion_pep, 500) : null,
        }
      });

      for (const [index, alias] of (dto.aliases || []).map((value) => normalizeOperationalText(value, 300)).filter(Boolean).entries()) {
        await tx.comparecienteAlias.create({
          data: { compareciente_id: compareciente.id, alias, principal: index === 0 },
        });
      }

      // 3. Crear Domicilio principal si se proporciona
      if (dto.domicilio_principal) {
        await tx.comparecienteDomicilio.create({
          data: {
            compareciente_id: compareciente.id,
            tipo: dto.domicilio_principal.tipo || 'PARTICULAR',
            ...this.operationalAddress(dto.domicilio_principal),
            comprobado: Boolean(dto.domicilio_principal.comprobado),
            documento_comprobante_id: dto.domicilio_principal.documento_comprobante_id || null,
            principal: true,
            creado_por_id: dto.creado_por_id
          }
        });
      }

      if (dto.domicilio_fiscal) {
        await tx.comparecienteDomicilio.create({ data: {
          compareciente_id: compareciente.id, tipo: 'FISCAL', principal: false,
          ...this.operationalAddress(dto.domicilio_fiscal), creado_por_id: dto.creado_por_id,
        } });
      }

      // 4. Crear Contacto principal si se proporciona
      if (dto.contacto_principal) {
        await tx.comparecienteContacto.create({
          data: {
            compareciente_id: compareciente.id,
            tipo: dto.contacto_principal.tipo || 'TELEFONO',
            valor: dto.contacto_principal.valor,
            principal: true,
            creado_por_id: dto.creado_por_id
          }
        });
      }
      for (const contact of [
        dto.telefono ? { tipo: 'TELEFONO' as const, valor: dto.telefono.trim() } : null,
        dto.correo ? { tipo: 'CORREO' as const, valor: dto.correo.trim().toLowerCase() } : null,
      ].filter((item): item is { tipo: 'TELEFONO' | 'CORREO'; valor: string } => Boolean(item?.valor))) {
        if (!dto.contacto_principal || dto.contacto_principal.tipo !== contact.tipo) {
          await tx.comparecienteContacto.create({ data: { compareciente_id: compareciente.id, tipo: contact.tipo, valor: contact.valor, principal: !dto.contacto_principal, creado_por_id: dto.creado_por_id } });
        }
      }

      // 5. La identificación existe como registro pendiente hasta que una persona la valide.
      if (dto.identificacion_principal?.numero || dto.identificacion_principal?.tipo_identificacion) {
        await tx.comparecienteIdentificacion.create({
          data: {
            compareciente_id: compareciente.id,
            tipo_identificacion: dto.identificacion_principal.tipo_identificacion || 'INE',
            numero: dto.identificacion_principal.numero || null,
            autoridad_emisora: optionalOperationalText(dto.identificacion_principal.autoridad_emisora, 240),
            pais_emisor: normalizeOperationalText(dto.identificacion_principal.pais_emisor || 'México', 120),
            fecha_expedicion: validateOptionalDate(dto.identificacion_principal.fecha_expedicion, 'La fecha de expedición'),
            fecha_vencimiento: validateOptionalDate(dto.identificacion_principal.fecha_vencimiento, 'La fecha de vencimiento'),
            principal: true,
            creado_por_id: dto.creado_por_id,
          },
        });
      }

      // 6. Registrar Evento de Auditoría y Outbox
      const correlationId = crypto.randomUUID();
      await tx.auditLog.create({
        data: {
          user_id: dto.creado_por_id,
          accion: 'CREAR_PERSONA_FISICA',
          entidad: 'Compareciente',
          entidad_id: compareciente.id,
          valores_nuevos: JSON.parse(JSON.stringify({ compareciente, personaFisica })),
          detalles: { modulo: 'COMPARECIENTES' },
          correlation_id: correlationId
        }
      });

      const organizationId = requireActorContext().organizationId;
      await enqueueComparecienteCreatedTx(tx, {
        organizationId, comparecienteId: compareciente.id, actorUserId: dto.creado_por_id,
        tipoPersona: 'FISICA', identityLabel: nombreCompleto, correlationId,
      });

      return { compareciente, personaFisica };
    };
    return transaction ? create(transaction) : this.prisma.$transaction(create, { timeout: 15_000 });
  }

  /**
   * Crear Persona Moral en transacción inmutable
   */
  public async crearPersonaMoral(dto: {
    razon_social: string;
    actividad_economica?: string;
    giro?: string;
    admision_extranjeros?: string;
    nombre_comercial?: string;
    tipo_societario?: string;
    nacionalidad?: string;
    rfc?: string;
    fecha_constitucion?: string;
    folio_mercantil?: string;
    objeto_social_resumido?: string;
    domicilio_principal?: any;
    domicilio_fiscal?: any;
    contacto_principal?: any;
    telefono?: string;
    correo?: string;
    duracion?: string;
    fecha_inscripcion_mercantil?: string;
    estatus_societario?: string;
    observaciones?: string;
    creado_por_id: string;
  }, transaction?: Prisma.TransactionClient, operationId?: string) {
    const cleanLegalName = this.uppercase(dto.razon_social) || '';
    const nombreBusqueda = this.normalizeSearchString(cleanLegalName);
    if (!nombreBusqueda) throw new Error('La razón social es obligatoria.');
    const cleanRfc = validateRfc(dto.rfc, 'MORAL');
    const incorporationDate = validateOptionalDate(dto.fecha_constitucion, 'La fecha de constitución');

    const create = async (tx: Prisma.TransactionClient) => {
      const stableId=operationId?extractionCorrelationId(`party-create:${requireActorContext().organizationId}:${dto.creado_por_id}:${operationId}`):undefined;
      if(stableId){
        await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:party-create:${stableId}`}))`);
        const previous=await tx.compareciente.findFirst({where:{id:stableId,organization_id:requireActorContext().organizationId},include:{personaMoral:true}});
        if(previous){
          if(previous.archived_at||previous.nombre_busqueda!==nombreBusqueda||!previous.personaMoral) throw Object.assign(new Error('La operación de alta ya existe con otros datos.'),{code:'PARTY_CREATE_IDEMPOTENCY_CONFLICT'});
          const {personaMoral,...compareciente}=previous;return {compareciente,personaMoral};
        }
      }
      const identityKey = cleanRfc || nombreBusqueda;
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:compareciente:${identityKey}`}))`);
      if (cleanRfc) {
        const duplicate = await tx.personaMoral.findFirst({
          where: { archived_at: null, rfc: { equals: cleanRfc, mode: 'insensitive' } },
          select: { compareciente_id: true },
        });
        if (duplicate) throw new Error(`Ya existe una persona moral con el mismo RFC (${duplicate.compareciente_id}).`);
      }

      // 1. Crear cabecera compareciente
      const compareciente = await tx.compareciente.create({
        data: {
          ...(stableId?{id:stableId}:{}),
          tipo_persona: TipoPersona.MORAL,
          nombre_busqueda: nombreBusqueda,
          observaciones: optionalOperationalText(dto.observaciones),
          creado_por_id: dto.creado_por_id
        }
      });

      // 2. Crear subperfil persona_moral
      const personaMoral = await tx.personaMoral.create({
        data: {
          compareciente_id: compareciente.id,
          razon_social: cleanLegalName,
          actividad_economica: selectedPartyOption('actividad_economica',dto.actividad_economica),
          giro: selectedPartyOption('giro',dto.giro),
          admision_extranjeros: admissionClause(dto.admision_extranjeros),
          nombre_comercial: this.uppercase(dto.nombre_comercial),
          tipo_societario: optionalOperationalText(dto.tipo_societario, 240),
          nacionalidad: normalizeOperationalText(dto.nacionalidad || 'Mexicana', 120),
          rfc: cleanRfc,
          fecha_constitucion: incorporationDate,
          duracion: normalizeOperationalText(dto.duracion || 'Indefinida', 240),
          folio_mercantil: dto.folio_mercantil,
          objeto_social_resumido: optionalOperationalText(dto.objeto_social_resumido, 4_000),
          fecha_inscripcion_mercantil: validateOptionalDate(dto.fecha_inscripcion_mercantil, 'La fecha de inscripción mercantil'),
          estatus_societario: dto.estatus_societario?.trim() || 'ACTIVA',
        }
      });

      if (dto.domicilio_principal) {
        await tx.comparecienteDomicilio.create({
          data: {
            compareciente_id: compareciente.id,
            tipo: dto.domicilio_principal.tipo || 'FISCAL',
            ...this.operationalAddress(dto.domicilio_principal),
            principal: true,
            creado_por_id: dto.creado_por_id,
          },
        });
      }
      if (dto.domicilio_fiscal) {
        await tx.comparecienteDomicilio.create({ data: {
          compareciente_id: compareciente.id, tipo: 'FISCAL', principal: true,
          ...this.operationalAddress(dto.domicilio_fiscal), creado_por_id: dto.creado_por_id,
        } });
      }
      if (dto.contacto_principal?.valor) {
        await tx.comparecienteContacto.create({
          data: {
            compareciente_id: compareciente.id,
            tipo: dto.contacto_principal.tipo || 'CORREO',
            valor: String(dto.contacto_principal.valor).trim(),
            principal: true,
            creado_por_id: dto.creado_por_id,
          },
        });
      }
      for (const contact of [
        dto.telefono ? { tipo: 'TELEFONO' as const, valor: dto.telefono.trim() } : null,
        dto.correo ? { tipo: 'CORREO' as const, valor: dto.correo.trim().toLowerCase() } : null,
      ].filter((item): item is { tipo: 'TELEFONO' | 'CORREO'; valor: string } => Boolean(item?.valor))) {
        if (!dto.contacto_principal || dto.contacto_principal.tipo !== contact.tipo) await tx.comparecienteContacto.create({ data: { compareciente_id: compareciente.id, tipo: contact.tipo, valor: contact.valor, principal: !dto.contacto_principal, creado_por_id: dto.creado_por_id } });
      }

      // 3. Registrar Evento de Auditoría y Outbox
      const correlationId = crypto.randomUUID();
      await tx.auditLog.create({
        data: {
          user_id: dto.creado_por_id,
          accion: 'CREAR_PERSONA_MORAL',
          entidad: 'Compareciente',
          entidad_id: compareciente.id,
          valores_nuevos: JSON.parse(JSON.stringify({ compareciente, personaMoral })),
          detalles: { modulo: 'COMPARECIENTES' },
          correlation_id: correlationId
        }
      });

      const organizationId = requireActorContext().organizationId;
      await enqueueComparecienteCreatedTx(tx, {
        organizationId, comparecienteId: compareciente.id, actorUserId: dto.creado_por_id,
        tipoPersona: 'MORAL', identityLabel: dto.razon_social, correlationId,
      });

      return { compareciente, personaMoral };
    };
    return transaction ? create(transaction) : this.prisma.$transaction(create, { timeout: 15_000 });
  }

  /** Edición explícita del dato maestro. No altera snapshots de cumplimiento ni relaciones históricas. */
  public async actualizarMaster(id: string, dto: Record<string, any>, actorUserId: string) {
    return this.prisma.$transaction(async (tx) => {
      const organizationId = requireActorContext().organizationId;
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:compareciente-master:${organizationId}:${id}`}))`);
      const current = await tx.compareciente.findFirst({ where: { id, archived_at: null }, include: {
        personaFisica: true, personaMoral: true,
        domicilios: { where: { archived_at: null, vigente: true } },
        contactos: { where: { archived_at: null, activo: true } },
        identificaciones: { where: { archived_at: null, principal: true }, take: 1 },
        aliases: { where: { archived_at: null, activo: true } },
        datosFuente: { where: { archived_at: null, estado: { in: ['PENDIENTE_CONFIRMACION', 'EN_CONFLICTO'] } } },
      } });
      if (!current) throw new Error('Compareciente no encontrado.');
      if (dto.expectedVersion !== undefined && (!Number.isSafeInteger(dto.expectedVersion) || dto.expectedVersion !== current.version)) {
        throw Object.assign(new Error('La ficha cambió en otra sesión. Recarga antes de guardar.'), { code: 'COMPARECIENTE_VERSION_CONFLICT' });
      }
      const identityBefore = await loadScreeningIdentity(tx, organizationId, id);
      const validationFingerprintBefore = validationFingerprint(current);
      let nombreBusqueda = current.nombre_busqueda;
      if (current.tipo_persona === 'FISICA' && current.personaFisica) {
        const nombre = this.uppercase(dto.nombre ?? current.personaFisica.nombre) || '';
        const apellidoPaterno = dto.apellido_paterno === undefined ? current.personaFisica.apellido_paterno : this.uppercase(dto.apellido_paterno);
        const apellidoMaterno = dto.apellido_materno === undefined ? current.personaFisica.apellido_materno : this.uppercase(dto.apellido_materno);
        if (!nombre) throw new Error('El nombre es obligatorio.');
        const completo = [nombre, apellidoPaterno, apellidoMaterno].filter(Boolean).join(' ');
        nombreBusqueda = this.normalizeSearchString(completo);
        await tx.personaFisica.update({ where: { compareciente_id: id }, data: {
          nombre, apellido_paterno: apellidoPaterno, apellido_materno: apellidoMaterno, nombre_completo_calculado: completo,
          rfc: dto.rfc === undefined ? current.personaFisica.rfc : validateRfc(dto.rfc, 'FISICA'),
          curp: dto.curp === undefined ? current.personaFisica.curp : validateCurp(dto.curp),
          sexo: dto.sexo === undefined ? current.personaFisica.sexo : dto.sexo || null,
          fecha_nacimiento: dto.fecha_nacimiento === undefined ? current.personaFisica.fecha_nacimiento : validateOptionalDate(dto.fecha_nacimiento, 'La fecha de nacimiento'),
          lugar_nacimiento: dto.lugar_nacimiento === undefined ? current.personaFisica.lugar_nacimiento : optionalOperationalText(dto.lugar_nacimiento, 240),
          pais_nacimiento: dto.pais_nacimiento === undefined ? current.personaFisica.pais_nacimiento : optionalOperationalText(dto.pais_nacimiento, 120),
          nacionalidad: dto.nacionalidad === undefined ? current.personaFisica.nacionalidad : normalizeOperationalText(dto.nacionalidad || 'Mexicana', 120),
          estado_civil: dto.estado_civil === undefined ? current.personaFisica.estado_civil : dto.estado_civil || null,
          regimen_matrimonial: dto.regimen_matrimonial === undefined ? current.personaFisica.regimen_matrimonial : dto.regimen_matrimonial || null,
          ocupacion: dto.ocupacion === undefined ? current.personaFisica.ocupacion : optionalOperationalText(dto.ocupacion, 240),
          escolaridad: dto.escolaridad === undefined ? current.personaFisica.escolaridad : optionalOperationalText(dto.escolaridad, 240),
          actividad_economica: selectedPartyOption('actividad_economica',dto.actividad_economica,current.personaFisica.actividad_economica),
          giro: selectedPartyOption('giro',dto.giro,current.personaFisica.giro),
          pep_estado: dto.pep_estado === undefined ? current.personaFisica.pep_estado : dto.pep_estado,
          pep: dto.pep_estado === undefined ? current.personaFisica.pep : dto.pep_estado === 'SI',
          relacion_pep: dto.relacion_pep === undefined ? current.personaFisica.relacion_pep : dto.pep_estado === 'SI' ? optionalOperationalText(dto.relacion_pep, 500) : null,
        } });
      }
      if (current.tipo_persona === 'MORAL' && current.personaMoral) {
        const razonSocial = this.uppercase(dto.razon_social ?? current.personaMoral.razon_social) || '';
        if (!razonSocial) throw new Error('La razón social es obligatoria.');
        nombreBusqueda = this.normalizeSearchString(razonSocial);
        await tx.personaMoral.update({ where: { compareciente_id: id }, data: {
          razon_social: razonSocial,
          actividad_economica: selectedPartyOption('actividad_economica',dto.actividad_economica,current.personaMoral.actividad_economica),
          giro: selectedPartyOption('giro',dto.giro,current.personaMoral.giro),
          admision_extranjeros: dto.admision_extranjeros === undefined ? current.personaMoral.admision_extranjeros : admissionClause(dto.admision_extranjeros),
          nombre_comercial: dto.nombre_comercial === undefined ? current.personaMoral.nombre_comercial : this.uppercase(dto.nombre_comercial),
          tipo_societario: dto.tipo_societario === undefined ? current.personaMoral.tipo_societario : optionalOperationalText(dto.tipo_societario, 240),
          rfc: dto.rfc === undefined ? current.personaMoral.rfc : validateRfc(dto.rfc, 'MORAL'),
          nacionalidad: dto.nacionalidad === undefined ? current.personaMoral.nacionalidad : normalizeOperationalText(dto.nacionalidad || 'Mexicana', 120),
          fecha_constitucion: dto.fecha_constitucion === undefined ? current.personaMoral.fecha_constitucion : validateOptionalDate(dto.fecha_constitucion, 'La fecha de constitución'),
          duracion: dto.duracion === undefined ? current.personaMoral.duracion : optionalOperationalText(dto.duracion, 240),
          folio_mercantil: dto.folio_mercantil === undefined ? current.personaMoral.folio_mercantil : String(dto.folio_mercantil || '').trim() || null,
          objeto_social_resumido: dto.objeto_social_resumido === undefined ? current.personaMoral.objeto_social_resumido : optionalOperationalText(dto.objeto_social_resumido, 4_000),
          fecha_inscripcion_mercantil: dto.fecha_inscripcion_mercantil === undefined ? current.personaMoral.fecha_inscripcion_mercantil : validateOptionalDate(dto.fecha_inscripcion_mercantil, 'La fecha de inscripción mercantil'),
          estatus_societario: dto.estatus_societario === undefined ? current.personaMoral.estatus_societario : String(dto.estatus_societario || '').trim() || null,
        } });
      }

      if (Array.isArray(dto.aliases)) {
        await tx.comparecienteAlias.updateMany({ where: { compareciente_id: id, archived_at: null }, data: { activo: false, archived_at: new Date() } });
        for (const [index, alias] of dto.aliases.map((value: unknown) => this.uppercase(value)).filter(Boolean).entries()) {
          await tx.comparecienteAlias.create({ data: { compareciente_id: id, alias: alias!, principal: index === 0 } });
        }
      }

      for (const [type, field] of [['TELEFONO', 'telefono'], ['CORREO', 'correo']] as const) {
        if (dto[field] === undefined) continue;
        const value = String(dto[field] || '').trim();
        const existing = current.contactos.find((item) => item.tipo === type);
        if (!value && existing) await tx.comparecienteContacto.update({ where: { id: existing.id }, data: { activo: false, archived_at: new Date() } });
        if (value && existing) await tx.comparecienteContacto.update({ where: { id: existing.id }, data: { valor: type === 'CORREO' ? value.toLowerCase() : value } });
        if (value && !existing) await tx.comparecienteContacto.create({ data: { compareciente_id: id, tipo: type, valor: type === 'CORREO' ? value.toLowerCase() : value, principal: true, creado_por_id: actorUserId } });
      }

      for (const [type, field] of [['PARTICULAR', 'domicilio_particular'], ['FISCAL', 'domicilio_fiscal'], ['SOCIAL', 'domicilio_social']] as const) {
        if (type === 'SOCIAL' && current.tipo_persona !== 'MORAL') continue;
        if (dto[field] === undefined) continue;
        const address = dto[field] || {};
        const existing = current.domicilios.find((item) => item.tipo === type);
        const data = this.operationalAddress(address);
        if (existing) await tx.comparecienteDomicilio.update({ where: { id: existing.id }, data: { ...data, referencia: address.referencia === undefined ? undefined : data.referencia } });
        else if (Object.entries(data).some(([key, value]) => value && (key !== 'pais' || normalizedComparableValue(value) !== 'MEXICO'))) {
          const principal = type === 'PARTICULAR' || (type === 'SOCIAL' && !current.domicilios.some(item => item.principal));
          await tx.comparecienteDomicilio.create({ data: { ...data, compareciente_id: id, tipo: type, principal, creado_por_id: actorUserId } });
        }
      }

      if (dto.identificacion !== undefined) {
        const identification = dto.identificacion || {};
        const existing = current.identificaciones[0];
        const data = {
          tipo_identificacion: identification.tipo_identificacion || 'INE', numero: String(identification.numero || '').trim() || null,
          autoridad_emisora: String(identification.autoridad_emisora || '').trim() || null, pais_emisor: String(identification.pais_emisor || 'México').trim(),
          fecha_expedicion: validateOptionalDate(identification.fecha_expedicion, 'La fecha de expedición'),
          fecha_vencimiento: validateOptionalDate(identification.fecha_vencimiento, 'La fecha de vencimiento'),
        };
        if (existing) await tx.comparecienteIdentificacion.update({ where: { id: existing.id }, data });
        else if (data.numero) await tx.comparecienteIdentificacion.create({ data: { ...data, compareciente_id: id, principal: true, creado_por_id: actorUserId } });
      }

      const header = await tx.compareciente.update({ where: { id }, data: {
        nombre_busqueda: nombreBusqueda,
        observaciones: dto.observaciones === undefined ? current.observaciones : optionalOperationalText(dto.observaciones),
        version: { increment: 1 },
      } });

      for (const source of current.datosFuente) {
        const submittedValue = submittedWorkspaceValue(dto, source.campo);
        if (submittedValue === undefined) continue;
        const confirmedValue = String(submittedValue ?? '').trim() || null;
        const matchesProposal = normalizedComparableValue(confirmedValue) === normalizedComparableValue(source.valor_detectado);
        await tx.comparecienteDatoFuente.update({
          where: { id: source.id },
          data: {
            estado: matchesProposal ? 'CONFIRMADO' : 'EDITADO_MANUALMENTE',
            valor_confirmado: confirmedValue,
            confirmado_por_id: actorUserId,
            confirmado_at: new Date(),
          },
        });
      }
      const correlationId = crypto.randomUUID();
      const validationAfter = await tx.compareciente.findFirst({ where: { id, archived_at: null }, include: {
        personaFisica: true, personaMoral: true,
        domicilios: { where: { archived_at: null, vigente: true } },
        contactos: { where: { archived_at: null, activo: true } },
        identificaciones: { where: { archived_at: null, principal: true } },
      } });
      const validationChanged = validationAfter ? validationFingerprintBefore !== validationFingerprint(validationAfter) : false;
      const validatedRelations = validationChanged ? await tx.expedienteCompareciente.findMany({
        where: { organization_id: organizationId, compareciente_id: id, archived_at: null, estatus: 'ACTIVO', datos_validados: true },
        select: { id: true, expediente_id: true },
      }) : [];
      if (validatedRelations.length) {
        await tx.expedienteCompareciente.updateMany({
          where: { organization_id: organizationId, id: { in: validatedRelations.map((item) => item.id) }, datos_validados: true },
          data: { datos_validados: false, validado_por_id: null, validado_at: null },
        });
        for (const expedienteId of [...new Set(validatedRelations.map((item) => item.expediente_id))]) {
          await tx.expedienteActividad.create({ data: {
            organization_id: organizationId, expediente_id: expedienteId, usuario_id: actorUserId,
            tipo: 'AUDITORIA', categoria: 'OPERACION', titulo: 'Validación de compareciente invalidada',
            descripcion: 'Los datos maestros relevantes cambiaron y requieren una nueva revisión humana.',
            metadatos: { source: 'COMPARECIENTE_MASTER_CHANGE', compareciente_id: id, relation_ids: validatedRelations.filter((item) => item.expediente_id === expedienteId).map((item) => item.id) },
            seccion_relacionada: 'comparecientes', entidad_relacionada: 'Compareciente', entidad_relacionada_id: id,
          } });
        }
        await tx.auditLog.create({ data: {
          organization_id: organizationId, user_id: actorUserId, accion: 'INVALIDATE_EXPEDIENTE_PARTY_DATA_VALIDATION',
          entidad: 'Compareciente', entidad_id: id,
          valores_anteriores: { validated_relation_ids: validatedRelations.map((item) => item.id) },
          valores_nuevos: { datos_validados: false },
          detalles: { source: 'COMPARECIENTE_MASTER_CHANGE', affected_relations: validatedRelations.length },
          correlation_id: correlationId,
        } });
      }
      await tx.auditLog.create({ data: { organization_id: organizationId, user_id: actorUserId, accion: 'EDITAR_COMPARECIENTE', entidad: 'Compareciente', entidad_id: id, valores_anteriores: { version: current.version }, valores_nuevos: { version: header.version, campos: Object.keys(dto) }, detalles: { modulo: 'COMPARECIENTES', validaciones_relacion_invalidadas: validatedRelations.length }, correlation_id: correlationId, session_id: requireActorContext().sessionId } });
      const identityAfter = await loadScreeningIdentity(tx, organizationId, id);
      if (screeningIdentityFingerprint(identityBefore) !== screeningIdentityFingerprint(identityAfter)) {
        const event = await tx.domainEventOutbox.create({ data: {
          organization_id: organizationId, event_type: 'ComparecienteIdentityChanged', aggregate_type: 'Compareciente', aggregate_id: id,
          actor_user_id: actorUserId, correlation_id: correlationId,
          payload: JSON.parse(JSON.stringify({ compareciente_id: id, actor_user_id: actorUserId, from_fingerprint: screeningIdentityFingerprint(identityBefore), to_fingerprint: screeningIdentityFingerprint(identityAfter) })),
        } });
        await queueMasterScreeningTx(tx, { organizationId, comparecienteId: id, requestedById: actorUserId, triggerReason: 'RELEVANT_IDENTITY_CHANGED', triggerKey: `event:${event.id}`, triggerEventId: event.id, correlationId });
      }
      return header;
    }, { timeout: 15_000 });
  }

  /** Resuelve de forma auditable un conflicto documental de RFC/CURP. */
  public async resolverConflictoDato(comparecienteId: string, sourceId: string, action: 'CONSERVAR_ACTUAL' | 'ACTUALIZAR', actorUserId: string) {
    return this.prisma.$transaction(async (tx) => {
      const organizationId = requireActorContext().organizationId;
      const identityBefore = await loadScreeningIdentity(tx, organizationId, comparecienteId);
      const source = await tx.comparecienteDatoFuente.findFirst({ where: { id: sourceId, compareciente_id: comparecienteId, archived_at: null, estado: 'EN_CONFLICTO' }, include: { compareciente: { include: { personaFisica: true, personaMoral: true } } } });
      if (!source) throw new Error('El conflicto ya no está disponible.');
      const field = source.campo.toLowerCase();
      if (!['rfc', 'curp'].includes(field)) throw new Error('Este dato requiere revisión desde la edición de ficha.');
      const detected = String(source.valor_detectado || '').trim();
      const currentValue = field === 'curp' ? source.compareciente.personaFisica?.curp : source.compareciente.personaFisica?.rfc || source.compareciente.personaMoral?.rfc;
      if (action === 'ACTUALIZAR') {
        if (field === 'curp' && source.compareciente.personaFisica) await tx.personaFisica.update({ where: { compareciente_id: comparecienteId }, data: { curp: validateCurp(detected) } });
        if (field === 'rfc' && source.compareciente.personaFisica) await tx.personaFisica.update({ where: { compareciente_id: comparecienteId }, data: { rfc: validateRfc(detected, 'FISICA') } });
        if (field === 'rfc' && source.compareciente.personaMoral) await tx.personaMoral.update({ where: { compareciente_id: comparecienteId }, data: { rfc: validateRfc(detected, 'MORAL') } });
        await tx.compareciente.update({ where: { id: comparecienteId }, data: { version: { increment: 1 } } });
      }
      const updated = await tx.comparecienteDatoFuente.update({ where: { id: source.id }, data: { estado: action === 'ACTUALIZAR' ? 'CONFIRMADO' : 'DESCARTADO', valor_confirmado: action === 'ACTUALIZAR' ? detected : currentValue || null, confirmado_por_id: actorUserId, confirmado_at: new Date() } });
      const correlationId = crypto.randomUUID();
      await tx.auditLog.create({ data: { user_id: actorUserId, accion: action === 'ACTUALIZAR' ? 'ACTUALIZAR_DATO_DESDE_DOCUMENTO' : 'CONSERVAR_DATO_MAESTRO', entidad: 'Compareciente', entidad_id: comparecienteId, valores_anteriores: { campo: source.campo, actual: currentValue, detectado: detected }, valores_nuevos: { campo: source.campo, valor: updated.valor_confirmado, estado: updated.estado }, detalles: { modulo: 'COMPARECIENTES', fuente_id: source.id }, correlation_id: correlationId } });
      if (action === 'ACTUALIZAR') {
        const identityAfter = await loadScreeningIdentity(tx, organizationId, comparecienteId);
        if (screeningIdentityFingerprint(identityBefore) !== screeningIdentityFingerprint(identityAfter)) {
          const event = await tx.domainEventOutbox.create({ data: { organization_id: organizationId, event_type: 'ComparecienteIdentityChanged', aggregate_type: 'Compareciente', aggregate_id: comparecienteId, actor_user_id: actorUserId, correlation_id: correlationId, payload: JSON.parse(JSON.stringify({ compareciente_id: comparecienteId, actor_user_id: actorUserId, source: 'DOCUMENT_CONFLICT_RESOLUTION' })) } });
          await queueMasterScreeningTx(tx, { organizationId, comparecienteId, requestedById: actorUserId, triggerReason: 'RELEVANT_IDENTITY_CHANGED', triggerKey: `event:${event.id}`, triggerEventId: event.id, correlationId });
        }
      }
      return updated;
    });
  }

  /** Archiva de forma reversible. Los comparecientes maestros nunca se eliminan físicamente. */
  public async archivarCompareciente(dto: {
    id: string;
    usuario_id: string;
    motivo?: string;
  }) {
    const comp = await this.prisma.compareciente.findUnique({
      where: { id: dto.id },
      include: {
        _count: {
          select: {
            expedientes: { where: { estatus: 'ACTIVO', archived_at: null } }
          }
        }
      }
    });

    if (!comp) throw new Error(`Compareciente con ID '${dto.id}' no encontrado.`);
    if (comp.archived_at) throw new Error('Este compareciente ya está archivado.');

    const tieneExpedientesActivos = comp._count.expedientes > 0;

    // Siempre archivar; conservar identidad, documentos, relaciones y trazabilidad.
    const correlationId = crypto.randomUUID();
    const archivado = await this.prisma.compareciente.update({
      where: { id: dto.id },
      data: { archived_at: new Date(), estatus: 'ARCHIVADO' as any }
    });

    await this.prisma.auditLog.create({
      data: {
        user_id: dto.usuario_id,
        accion: 'ARCHIVAR_COMPARECIENTE',
        entidad: 'Compareciente',
        entidad_id: dto.id,
        valores_nuevos: { archivado: true, motivo: dto.motivo || 'Sin motivo especificado' },
        detalles: {
          modulo: 'COMPARECIENTES',
          modo: 'ARCHIVADO',
          tenia_expedientes_activos: tieneExpedientesActivos,
          modo_solicitado: 'ARCHIVAR'
        },
        correlation_id: correlationId
      }
    });

    return { accion: 'ARCHIVADO', id: dto.id, archivado_at: archivado.archived_at };
  }

  /**
   * Obtiene el Archivo Documental del Compareciente con URLs firmadas y agrupado por carpetas
   */
  public async obtenerArchivoDocumental(comparecienteId: string) {
    const compareciente = await this.prisma.compareciente.findUnique({
      where: { id: comparecienteId },
      include: {
        documentos: {
          where: { archived_at: null },
          include: {
            documento: true
          }
        },
        personaFisica: true,
        personaMoral: true
      }
    });

    if (!compareciente) throw new Error('Compareciente no encontrado');

    const isMoral = compareciente.tipo_persona === 'MORAL';
    const carpetasBase = isMoral
      ? ['Constitución', 'Fiscal', 'Domicilio', 'Representación', 'Registro Mercantil', 'Identificaciones', 'Otros']
      : ['Identificación', 'Fiscal', 'Domicilio', 'Estado Civil', 'Migratorio', 'Poderes', 'Otros'];

    const items: any[] = [];
    for (const link of compareciente.documentos) {
      const doc = link.documento;
      items.push({
        id: doc.id,
        link_id: link.id,
        nombre: doc.nombre_original,
        filename: doc.nombre_original,
        categoria: link.categoria,
        mime_type: doc.mime_type,
        size_bytes: doc.size_bytes,
        fecha_carga: doc.fecha_carga,
        estatus: doc.estatus,
        principal: link.principal,
        download_path: `/comparecientes/${comparecienteId}/documentos/${doc.id}/descargar`,
      });
    }

    return {
      compareciente_id: comparecienteId,
      tipo_persona: compareciente.tipo_persona,
      carpetas_sugeridas: carpetasBase,
      documentos: items
    };
  }

  /** Descarga autenticada: nunca expone storage_key ni URL interna al cliente. */
  public async descargarDocumento(comparecienteId: string, documentoId: string) {
    const link = await this.prisma.comparecienteDocumento.findFirst({
      where: { compareciente_id: comparecienteId, documento_id: documentoId, archived_at: null, estatus: 'ACTIVO' },
      include: { documento: true },
    });
    if (!link) throw new Error('El documento no está disponible para este compareciente.');
    const { downloadFile } = await import('./supabase.service');
    const buffer = await downloadFile(link.documento.storage_key);
    return { buffer, mimeType: link.documento.mime_type, fileName: link.documento.nombre_original };
  }

  /**
   * Sube y vincula un nuevo documento directamente al Archivo Documental del Compareciente
   */
  public async agregarDocumentoMaster(params: {
    comparecienteId: string;
    userId: string;
    buffer: Buffer;
    fileName: string;
    mimeType: string;
    categoria?: string;
    fechaEmision?: string;
    fechaVencimiento?: string;
    observaciones?: string;
    vigencia?: 'VIGENTE' | 'HISTORICO';
    replaceDocumentId?: string;
  }) {
    const { comparecienteId, userId, buffer, fileName, mimeType } = params;
    const categoryKey = params.categoria || 'OTROS';
    const classification = classifyPartyDocument(categoryKey);
    const categoria = classification.categoria;
    if (params.replaceDocumentId && (params.vigencia === 'HISTORICO' || ['OTROS', 'IDENTIFICACION'].includes(categoryKey) || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(params.replaceDocumentId))) {
      throw new Error('Para sustituir, elige un documento vigente de la misma categoría determinada.');
    }
    const allowedMimeTypes = new Set([
      'application/pdf',
      'image/jpeg',
      'image/png',
      'image/webp',
      'image/heic',
      'image/heif',
      'image/gif',
      'image/bmp',
      'application/msword',
      'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      'application/xml',
      'text/plain',
      'application/zip',
    ]);
    if (!allowedMimeTypes.has(mimeType)) {
      throw new Error('Tipo de archivo no permitido. Usa PDF, JPG/JPEG, PNG, WEBP, HEIC/HEIF, GIF, DOCX, XML, TXT o ZIP.');
    }
    if (!Object.values(TipoDocumentoCompareciente).includes(categoria as TipoDocumentoCompareciente)) {
      throw new Error('La categoría documental seleccionada no es válida.');
    }
    const [compareciente, actor] = await Promise.all([
      this.prisma.compareciente.findFirst({ where: { id: comparecienteId, archived_at: null }, select: { id: true } }),
      this.prisma.user.findFirst({ where: { id: userId, activo: true }, select: { id: true } }),
    ]);
    if (!compareciente) throw new Error('Compareciente no encontrado o archivado.');
    if (!actor) throw new Error('Usuario activo requerido para cargar documentos.');

    const fechaEmision = validateOptionalDate(params.fechaEmision, 'La fecha de emisión');
    const fechaVencimiento = validateOptionalDate(params.fechaVencimiento, 'La fecha de vencimiento');
    const fileChecksum = crypto.createHash('sha256').update(buffer).digest('hex');
    const safeFileName = fileName.replace(/[^a-zA-Z0-9._-]/g, '_').slice(-180) || 'documento';
    const actorContext = requireActorContext();
    const storageKey = `organizations/${actorContext.organizationId}/documentos/comparecientes/${comparecienteId}/${Date.now()}_${crypto.randomUUID()}_${safeFileName}`;
    const { uploadFile, deleteFile } = await import('./supabase.service');
    await uploadFile(buffer, storageKey, mimeType);

    try {
      return await this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`party-document:${actorContext.organizationId}:${comparecienteId}`}))`;
        const documentScope = { organization_id: actorContext.organizationId, compareciente_id: comparecienteId, archived_at: null, estatus: 'ACTIVO' as const };
        const duplicate = await tx.comparecienteDocumento.findFirst({ where: {
          ...documentScope, documento: { checksum_sha256: fileChecksum },
        }, select: { id: true } });
        if (duplicate) throw new Error('Este archivo ya está vinculado a la ficha, aunque tenga otro nombre. Revisa también los históricos.');
        const replaced = params.replaceDocumentId ? await tx.comparecienteDocumento.findFirst({ where: {
          ...documentScope, documento_id: params.replaceDocumentId, ...classification, vigencia: 'VIGENTE',
        }, select: { id: true } }) : null;
        if (params.replaceDocumentId && !replaced) throw new Error('El archivo anterior ya no está vigente o no corresponde a la categoría seleccionada.');
        if (params.vigencia !== 'HISTORICO' && partyDocumentSingleSlot(categoryKey) && await tx.comparecienteDocumento.findFirst({ where: { ...documentScope, ...classification, vigencia: 'VIGENTE', ...(replaced ? { id: { not: replaced.id } } : {}) }, select: { id: true } })) throw occupiedPartyDocumentError();
        const docMaster = await tx.documento.create({
          data: {
            nombre_original: fileName,
            nombre_interno: storageKey,
            tipo: categoria,
            categoria: 'OTROS',
            mime_type: mimeType,
            size_bytes: buffer.length,
            checksum_sha256: fileChecksum,
            storage_key: storageKey,
            fecha_emision: fechaEmision,
            fecha_vigencia: fechaVencimiento,
            observaciones: params.observaciones,
            estatus: 'PENDIENTE',
            subido_por_id: actor.id,
            compareciente_id: comparecienteId,
          },
        });

        const vinculo = await tx.comparecienteDocumento.create({
          data: {
            compareciente_id: comparecienteId,
            documento_id: docMaster.id,
            categoria: categoria as TipoDocumentoCompareciente,
            subcategoria: classification.subcategoria,
            fecha_documento: fechaEmision,
            fecha_vencimiento: fechaVencimiento,
            observaciones: params.observaciones,
            vigencia: params.vigencia === 'HISTORICO' ? 'HISTORICO' : 'VIGENTE',
            creado_por_id: actor.id,
          },
        });
        await tx.auditLog.create({ data: {
          user_id: actor.id, accion: 'CARGAR_DOCUMENTO_COMPARECIENTE', entidad: 'ComparecienteDocumento', entidad_id: vinculo.id,
          valores_nuevos: { documento_id: docMaster.id, nombre: fileName, categoria },
          detalles: { modulo: 'COMPARECIENTES', compareciente_id: comparecienteId }, correlation_id: crypto.randomUUID(),
        } });
        if (replaced) {
          const archived = await tx.comparecienteDocumento.updateMany({ where: { ...documentScope, id: replaced.id, vigencia: 'VIGENTE', categoria: categoria as TipoDocumentoCompareciente }, data: { vigencia: 'HISTORICO' } });
          if (archived.count !== 1) throw new Error('El documento anterior cambió mientras se guardaba la sustitución. No se aplicaron cambios.');
          await tx.auditLog.create({ data: {
            user_id: actor.id, accion: 'CLASIFICAR_DOCUMENTO_COMPARECIENTE', entidad: 'ComparecienteDocumento', entidad_id: replaced.id,
            valores_anteriores: { vigencia: 'VIGENTE' }, valores_nuevos: { vigencia: 'HISTORICO', sustituto: docMaster.id },
            detalles: { modulo: 'COMPARECIENTES', compareciente_id: comparecienteId, documento_id: params.replaceDocumentId }, correlation_id: crypto.randomUUID(),
          } });
        }
        await ComplianceDocumentService.syncEligibleComparecienteEvidenceTx(tx, {
          id: actor.id,
          organizationId: actorContext.organizationId,
          rol: actorContext.role,
          sessionId: actorContext.sessionId,
        }, { comparecienteId, documentId: docMaster.id });
        return { docMaster, vinculo };
      });
    } catch (error) {
      try {
        await deleteFile(storageKey);
      } catch (cleanupError) {
        console.error('[COMPARECIENTE_DOCUMENT_STORAGE_CLEANUP_FAILED]', cleanupError);
      }
      throw error;
    }
  }

  /** Reclasifica la relación documental sin alterar ni duplicar el blob. */
  public async actualizarVigenciaDocumentoMaster(comparecienteId: string, documentoId: string, vigencia: 'VIGENTE' | 'HISTORICO', actorUserId: string, options: { categoria?: string; replaceDocumentId?: string } = {}) {
    const actorContext = requireActorContext();
    if (!['VIGENTE', 'HISTORICO'].includes(vigencia)) throw new Error('Selecciona Vigente o Histórico.');
    return this.prisma.$transaction(async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`party-document:${actorContext.organizationId}:${comparecienteId}`}))`;
      const scope = { organization_id: actorContext.organizationId, compareciente_id: comparecienteId, archived_at: null, estatus: 'ACTIVO' as const };
      const link = await tx.comparecienteDocumento.findFirst({ where: { ...scope, documento_id: documentoId } });
      if (!link) throw new Error('El documento no está disponible para este compareciente.');
      const classification = options.categoria ? classifyPartyDocument(options.categoria) : { categoria: link.categoria, subcategoria: link.subcategoria };
      const categoryKey = partyDocumentCategory(classification);
      if (options.replaceDocumentId && (vigencia !== 'VIGENTE' || !partyDocumentSingleSlot(categoryKey) || options.replaceDocumentId === documentoId)) throw new Error('Selecciona otro documento vigente de la misma categoría para sustituir.');
      const replaced = options.replaceDocumentId ? await tx.comparecienteDocumento.findFirst({ where: { ...scope, ...classification, documento_id: options.replaceDocumentId, vigencia: 'VIGENTE' } }) : null;
      if (options.replaceDocumentId && !replaced) throw new Error('El archivo anterior cambió o no corresponde a la categoría seleccionada.');
      if (vigencia === 'VIGENTE' && partyDocumentSingleSlot(categoryKey)) {
        const occupied = await tx.comparecienteDocumento.findFirst({ where: { ...scope, ...classification, vigencia: 'VIGENTE', id: { notIn: [link.id, ...(replaced ? [replaced.id] : [])] } }, select: { id: true } });
        if (occupied) throw occupiedPartyDocumentError();
      }
      if (link.vigencia === vigencia && link.categoria === classification.categoria && (link.subcategoria || null) === (classification.subcategoria || null) && !replaced && (!options.categoria || link.clasificacion_automatica === false)) return link;
      if (replaced) {
        await tx.comparecienteDocumento.update({ where: { id: replaced.id }, data: { vigencia: 'HISTORICO' } });
        await tx.auditLog.create({ data: { user_id: actorUserId, accion: 'CLASIFICAR_DOCUMENTO_COMPARECIENTE', entidad: 'ComparecienteDocumento', entidad_id: replaced.id, valores_anteriores: { vigencia: 'VIGENTE' }, valores_nuevos: { vigencia: 'HISTORICO', sustituto: documentoId }, detalles: { modulo: 'COMPARECIENTES', compareciente_id: comparecienteId }, correlation_id: crypto.randomUUID() } });
      }
      const updated = await tx.comparecienteDocumento.update({ where: { id: link.id }, data: { vigencia, ...classification, ...(options.categoria ? { clasificacion_automatica: false } : {}) } });
      await tx.auditLog.create({ data: {
        user_id: actorUserId, accion: 'CLASIFICAR_DOCUMENTO_COMPARECIENTE', entidad: 'ComparecienteDocumento', entidad_id: link.id,
        valores_anteriores: { vigencia: link.vigencia, categoria: link.categoria, subcategoria: link.subcategoria || null }, valores_nuevos: { vigencia, ...classification },
        detalles: { modulo: 'COMPARECIENTES', compareciente_id: comparecienteId, documento_id: documentoId }, correlation_id: crypto.randomUUID(),
      } });
      return updated;
    });
  }

  /** Retiro lógico auditable: conserva el archivo maestro y su trazabilidad. */
  public async eliminarDocumentoMaster(comparecienteId: string, documentoId: string, actorUserId: string) {
    return this.prisma.$transaction(async (tx) => {
      const link = await tx.comparecienteDocumento.findFirst({
        where: { compareciente_id: comparecienteId, documento_id: documentoId, archived_at: null, estatus: 'ACTIVO' },
        include: { documento: { select: { nombre_original: true } } },
      });
      if (!link) throw new Error('El documento ya no está vinculado a este compareciente.');
      const archived = await tx.comparecienteDocumento.update({ where: { id: link.id }, data: { estatus: 'INACTIVO', archived_at: new Date() } });
      await tx.auditLog.create({ data: {
        user_id: actorUserId, accion: 'ELIMINAR_DOCUMENTO_COMPARECIENTE', entidad: 'ComparecienteDocumento', entidad_id: link.id,
        valores_anteriores: { documento_id: documentoId, nombre: link.documento.nombre_original, estatus: link.estatus },
        valores_nuevos: { estatus: 'INACTIVO', archivado: true },
        detalles: { modulo: 'COMPARECIENTES', compareciente_id: comparecienteId, eliminacion: 'LOGICA' }, correlation_id: crypto.randomUUID(),
      } });
      return archived;
    });
  }

  /**
   * Analiza todos los documentos activos de una ficha. Devuelve un borrador;
   * nunca modifica los datos maestros hasta que una persona guarda el formulario.
   */
  public async extraerDocumentosExistentesConIA(comparecienteId: string, actor: ComparecienteActor, requestKey: string) {
    const actorUserId = actor.id;
    const actorOrganizationId = actor.organizationId;
    if (!requestKey.trim() || requestKey.length > 100) throw new Error('La extracción requiere una clave de idempotencia válida.');
    const [links, compareciente] = await Promise.all([
      this.prisma.comparecienteDocumento.findMany({
        where: { organization_id: actorOrganizationId, compareciente_id: comparecienteId, archived_at: null, estatus: 'ACTIVO', vigencia: 'VIGENTE' },
        include: { documento: true },
        orderBy: [{ created_at: 'desc' }, { id: 'desc' }],
      }),
      this.prisma.compareciente.findFirst({ where: { id: comparecienteId, organization_id: actorOrganizationId, archived_at: null },
        select: { tipo_persona: true, personaFisica: { select: { curp: true, nombre_completo_calculado: true } }, personaMoral: { select: { razon_social: true } } } }),
    ]);
    if (!compareciente) throw new Error('El compareciente no existe o ya no está disponible.');
    if (!links.length) throw new Error('Carga al menos un documento antes de extraer información.');
    const { downloadFile } = await import('./supabase.service');
    const readable: DocumentoParaExtraccion[] = [];
    const skipped: string[] = [];
    const originAlerts: string[] = [];
    const sourceErrors: NonNullable<Awaited<ReturnType<typeof extraerMultiplesDocumentos>>['errores']> = [];
    for (const link of links) {
      try {
        assertDocumentarySourceScope(actorOrganizationId, link.documento.organization_id);
        if (isPraviaGeneratedPartyEvidence(link.documento)) {
          originAlerts.push(generatedOriginNotice(link.documento.nombre_original));
          continue;
        }
        const buffer = await downloadFile(link.documento.storage_key);
        verifyDocumentaryBytes(buffer, { sha256: link.documento.checksum_sha256, sizeBytes: link.documento.size_bytes });
        readable.push({ buffer, mimeType: link.documento.mime_type || 'application/octet-stream', tipoDocumento: partyDocumentCategory(link), clasificacionAutomatica: link.clasificacion_automatica === true, documentoId: link.documento.id, nombreOriginal: link.documento.nombre_original });
      } catch (error) {
        skipped.push(link.documento.nombre_original);
        sourceErrors.push({ documento_id: link.documento.id, nombre: link.documento.nombre_original,
          code: error instanceof DocumentarySourceError ? error.code : 'DOCUMENT_READ_FAILED',
          error: error instanceof DocumentarySourceError ? error.message : 'No fue posible recuperar el original.' });
      }
    }
    const evidence = await independentPartyEvidence(this.prisma, actorOrganizationId, readable);
    originAlerts.push(...evidence.ignored.map(document => generatedOriginNotice(document.nombreOriginal)));
    if (!evidence.accepted.length && originAlerts.length && !sourceErrors.length) throw new Error('Los formatos generados por PRAVIA no son fuentes independientes. Adjunta el documento original.');
    if (!evidence.accepted.length) throw new Error(sourceErrors.some(item => item.code === 'DOCUMENT_INTEGRITY_MISMATCH')
      ? 'Ningún original verificable: no se pudo confirmar la integridad de los documentos seleccionados.'
      : 'No fue posible leer los documentos disponibles.');
    try {
      const operationId = `compareciente-extraction:${actorOrganizationId}:${comparecienteId}:${requestKey}`;
      const correlationId = extractionCorrelationId(operationId);
      const read = await extraerMultiplesDocumentos(evidence.accepted, {
        actor: { userId: actor.id, organizationId: actor.organizationId, membershipId: actor.membershipId,
          role: actor.rol, permissions: actor.permissions, scope: actor.scope, sessionId: actor.sessionId },
        idempotencyKey: operationId, traceId: operationId, fullProfile: true, corporateProfile:compareciente.tipo_persona==='MORAL',
      });
      const extraction=compareciente.tipo_persona==='MORAL'?holdCorporateState(read,[...sourceErrors,...(read.errores||[])]):read;
      const ineIdentifiers = {
        cic: extraction.identificadores_ine?.cic
          ? (extraction.identificadores_ine.cic.toUpperCase().startsWith('IDMEX') ? extraction.identificadores_ine.cic.toUpperCase() : `IDMEX${extraction.identificadores_ine.cic.toUpperCase()}`)
          : undefined,
        ocr: extraction.identificadores_ine?.ocr?.trim() || undefined,
      };
      // When both identifiers are present there is deliberately no default.
      // Folio is selected by the human in the existing identification field.
      if (ineIdentifiers.cic && ineIdentifiers.ocr) extraction.campos = (extraction.campos || []).filter((field) => field.campo !== 'folio_identificacion');
      const personType = compareciente.tipo_persona as 'FISICA' | 'MORAL';
      const sources = partyDocumentSources(evidence.accepted, extraction.tipos_documentales);
      const cotejo = personType === 'FISICA' ? cotejarIneCurp(extraction.campos || [], { ine: extraction.documentos_ine,
        supporting: extraction.curp_cotejo_sources, confirmedCurp: compareciente.personaFisica?.curp })
        : { fields: extraction.campos || [], warnings: [] };
      const consolidated = consolidatePartyDocuments(cotejo.fields, sources, personType);
      {
        const eligibleAddresses = (extraction.domicilios_detectados || []).filter(address => !consolidated.excludedDocumentIds.includes(address.documento_id || ''));
        const holder = personType === 'MORAL' ? consolidated.values.razon_social || compareciente.personaMoral?.razon_social
          : compareciente.personaFisica?.nombre_completo_calculado || documentedPartyName(consolidated.values);
        const resolution = resolvePartyAddresses(eligibleAddresses, sources, Boolean(consolidated.proposals.nombre_completo || consolidated.proposals.razon_social?.estado === 'EN_CONFLICTO'), Boolean(skipped.length || extraction.errores?.length), holder, personType);
        const address = consolidateExtractedFields(resolution.fields);
        consolidated.reviewWarnings.push(...originAlerts, ...resolution.observations);
        Object.assign(consolidated.values, address.values);
        Object.assign(consolidated.proposals, address.proposals);
      }
      if (consolidated.values.correo_electronico && !consolidated.values.correo) consolidated.values.correo = consolidated.values.correo_electronico;
      if (consolidated.values.email && !consolidated.values.correo) consolidated.values.correo = consolidated.values.email;
      if (consolidated.values.celular && !consolidated.values.telefono) consolidated.values.telefono = consolidated.values.celular;
      const faltantes = missingApplicableComparecienteFields({ ...extraction, campos: Object.keys(consolidated.proposals).map(campo => ({ campo, valor: 'PROPUESTO', confianza: 'LECTURA_CLARA' })) }, personType);
      const persistProposals = () => this.prisma.$transaction(async (tx) => {
        await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${correlationId}))`);
        const prior = await tx.auditLog.findFirst({ where: { organization_id: actorOrganizationId,
          entidad_id: comparecienteId, accion: 'EXTRAER_DATOS_COMPARECIENTE_IA', correlation_id: correlationId },
        select: { id: true } });
        if (prior) return;
        for (const [field, proposal] of Object.entries(consolidated.proposals)) {
          const alternatives = proposal.estado === 'EN_CONFLICTO' ? proposal.alternativas : proposal.fuentes || [proposal];
          for (const alternative of alternatives) {
            const curpSource = extraction.documentos_curp?.find((document) => document.document_id === alternative.documento_id);
            const ineSource = extraction.documentos_ine?.some((document) => document.document_id === alternative.documento_id);
            const csfSource = extraction.documentos_csf?.find((document) => document.document_id === alternative.documento_id);
            const origin = alternative.verificacion_local === 'MRZ_TD3' ? { provider: 'LOCAL_DOCUMENTARY_CROSSCHECK', model: 'ICAO_TD3_V1' } : curpSource
              ? { provider: curpSource.source === 'DETERMINISTIC_PDF_TEXT' ? 'LOCAL_DETERMINISTIC' : 'LOCAL_OCR', model: curpSource.schema }
              : ineSource ? { provider: 'LOCAL_OCR', model: 'TESSERACT_SPA_IDENTITY_V1' }
              : csfSource ? { provider: csfSource.source.startsWith('LOCAL_OCR') ? 'LOCAL_OCR' : 'LOCAL_DETERMINISTIC', model: 'FISCAL_CSF_LOCAL_V1' }
              : { provider: extraction.proveedor, model: extraction.modelo };
            await tx.comparecienteDatoFuente.create({ data: {
              organization_id: actorOrganizationId, compareciente_id: comparecienteId, campo: field, entidad_destino: 'ComparecienteWorkspace',
              valor_detectado: alternative.valor || null, documento_id: alternative.documento_id?.split(':')[0] || null,
              pagina: alternative.pagina || null, fragmento_fuente: alternative.fragmento || null,
              proveedor_ia: origin.provider, modelo_ia: origin.model, confianza: alternative.confianza || null,
              estado: proposal.estado === 'EN_CONFLICTO' ? 'EN_CONFLICTO' : 'PENDIENTE_CONFIRMACION', correlation_id: correlationId,
            } });
          }
        }
        for (const document of extraction.documentos_curp || []) {
          const documentId = document.document_id.split(':')[0];
          for (const field of ['nombre_literal', 'folio_documental', 'entidad_registro', 'fecha_inscripcion', 'certificacion_literal'] as const) {
            const detected = document.fields[field];
            if (!detected) continue;
            const campo = `curp_${field}`;
            const existing = await tx.comparecienteDatoFuente.findFirst({ where: {
              organization_id: actorOrganizationId, compareciente_id: comparecienteId,
              documento_id: documentId, campo, archived_at: null,
              valor_detectado: detected.normalized,
            }, select: { id: true } });
            if (existing) continue;
            await tx.comparecienteDatoFuente.create({ data: {
              organization_id: actorOrganizationId, compareciente_id: comparecienteId,
              campo, entidad_destino: 'CURP_DOCUMENT_METADATA', valor_detectado: detected.normalized,
              documento_id: documentId, pagina: detected.page,
              fragmento_fuente: detected.literal, proveedor_ia: 'LOCAL_DETERMINISTIC',
              confianza: 'LECTURA_CLARA', estado: 'PENDIENTE_CONFIRMACION',
              correlation_id: correlationId,
            } });
          }
        }
        for (const document of extraction.documentos_csf || []) {
          const documentId = document.document_id.split(':')[0];
          const fiscalFields = [
            { campo: 'csf_sha256', value: document.sha256, fragment: document.source, page: null },
            ...document.regimenes_fiscales.map((regime) => ({
              campo: 'regimen_fiscal', value: regime.clave, fragment: regime.descripcion, page: null,
            })),
            ...(document.regimenes_documentales || []).map((regime) => ({ campo: 'csf_regimen_documental', value: regime.descripcion,
              fragment: regime.descripcion, page: regime.pagina })),
          ];
          for (const field of fiscalFields) {
            const existing = await tx.comparecienteDatoFuente.findFirst({ where: {
              organization_id: actorOrganizationId, compareciente_id: comparecienteId,
              documento_id: documentId, campo: field.campo,
              valor_detectado: field.value, archived_at: null,
            }, select: { id: true } });
            if (existing) continue;
            await tx.comparecienteDatoFuente.create({ data: {
              organization_id: actorOrganizationId, compareciente_id: comparecienteId,
              documento_id: documentId, campo: field.campo,
              entidad_destino: 'FISCAL_PROFILE', valor_detectado: field.value,
              fragmento_fuente: field.fragment || null, pagina: field.page, proveedor_ia: 'LOCAL_DETERMINISTIC',
              modelo_ia: 'FISCAL_CSF_LOCAL_V1', confianza: 'LECTURA_CLARA',
              estado: 'PENDIENTE_CONFIRMACION', correlation_id: correlationId,
            } });
          }
        }
        for (const document of extraction.documentos_ine || []) {
          const documentId = document.document_id.split(':')[0];
          const existing = await tx.comparecienteDatoFuente.findFirst({ where: {
            organization_id: actorOrganizationId, compareciente_id: comparecienteId,
            documento_id: documentId, campo: 'ine_ocr_processing_status', archived_at: null,
          }, select: { id: true } });
          if (!existing) await tx.comparecienteDatoFuente.create({ data: {
            organization_id: actorOrganizationId, compareciente_id: comparecienteId,
            documento_id: documentId, campo: 'ine_ocr_processing_status',
            entidad_destino: 'IDENTITY_DOCUMENT_REVIEW', valor_detectado: document.status,
            fragmento_fuente: document.method, proveedor_ia: 'LOCAL_OCR', modelo_ia: 'TESSERACT_SPA_IDENTITY_V1',
            confianza: document.identificadores_ine.cic || document.identificadores_ine.ocr ? 'LECTURA_DUDOSA' : 'LECTURA_DEFICIENTE',
            estado: 'PENDIENTE_CONFIRMACION', correlation_id: correlationId,
          } });
        }
        for (const [field, value] of Object.entries({ ine_cic: ineIdentifiers.cic, ine_ocr: ineIdentifiers.ocr })) {
          if (!value) continue;
          const existing = await tx.comparecienteDatoFuente.findFirst({ where: { organization_id: actorOrganizationId, compareciente_id: comparecienteId, campo: field, archived_at: null, valor_detectado: value }, select: { id: true } });
          if (!existing) await tx.comparecienteDatoFuente.create({ data: {
            organization_id: actorOrganizationId, compareciente_id: comparecienteId, campo: field, entidad_destino: 'ComparecienteWorkspace', valor_detectado: value,
            proveedor_ia: extraction.proveedor, modelo_ia: extraction.modelo, confianza: 'LECTURA_CLARA',
            estado: 'PENDIENTE_CONFIRMACION', correlation_id: correlationId,
          } });
        }
        await tx.auditLog.create({ data: {
          organization_id: actorOrganizationId, user_id: actorUserId, accion: 'EXTRAER_DATOS_COMPARECIENTE_IA', entidad: 'Compareciente', entidad_id: comparecienteId,
          valores_nuevos: { campos_propuestos: Object.keys(consolidated.proposals), conflictos: consolidated.conflicts.length, faltantes: faltantes.length, errores_lectura: skipped.length + (extraction.errores?.length || 0), documentos: readable.length },
          detalles: { modulo: 'COMPARECIENTES', persistencia_maestra: false,
            documentos_csf_locales: extraction.documentos_csf?.length || 0,
            identificaciones_ocr_local: extraction.documentos_ine?.length || 0,
            reextraccion: true }, correlation_id: correlationId, session_id: actor.sessionId,
        } });
      }, { maxWait: 10_000, timeout: 20_000 });
      // Retry only the rolled-back local persistence, never the paid provider
      // call. The advisory lock + audit key also handles an uncertain commit.
      for (let attempt = 0; attempt < 2; attempt += 1) {
        try { await persistProposals(); break; }
        catch (error) {
          if (attempt > 0 || !(error instanceof Prisma.PrismaClientKnownRequestError)
            || !['P2028', 'P2034'].includes(error.code)) throw error;
        }
      }
      return {
        values: consolidated.values, proposals: consolidated.proposals, conflicts: consolidated.conflicts,
        domicilios_detectados: [], documentos_omitidos: skipped,
        clasificaciones: partyClassificationPlan(links.map(link => ({ id: link.documento_id, category: partyDocumentCategory(link), manual: link.clasificacion_automatica === false })), extraction.tipos_documentales),
        errores: [...sourceErrors, ...(extraction.errores || [])],
        documentos_curp: extraction.documentos_curp || [],
        documentos_csf: extraction.documentos_csf || [],
        documentos_ine: (extraction.documentos_ine || []).map(({ curp_binding: _binding, ...document }) => document),
        identificadores_ine: consolidated.proposals.nombre_completo ? {} : ineIdentifiers,
        faltantes,
        resumen_ejecutivo: extraction.resumen_ejecutivo || '',
        alertas: [...(extraction.alertas || []), ...cotejo.warnings, ...consolidated.reviewWarnings],
        estructura_persona_moral: compareciente.tipo_persona === 'MORAL' ? extraction.estructura_persona_moral : undefined,
      };
    } catch (error) { throw error; }
  }
}
import { selectedPartyOption, admissionClause } from '../domain/partyEconomicCatalog';

import crypto from 'crypto';
import { Document, Packer, Paragraph, TextRun } from 'docx';
import type { Request } from 'express';
import { Prisma } from '@prisma/client';
import prisma from '../config/prisma';
import { expedienteAccessWhere } from '../middleware/auth.middleware';
import { deleteFile, downloadFile, uploadFile } from './supabase.service';
import { extraerMultiplesDocumentos, getOpenAIModelName, type DocumentoParaExtraccion } from './openaiDocument.service';
import { assertDocumentarySourceScope, DocumentarySourceError, verifyDocumentaryBytes } from '../domain/documentarySource';
import { calculateISR, ISRCalculationInput, ISRRateBracket, ISRRuleSetSnapshot, ISRValidationError } from '../domain/isrTaxEngine';
import { buildISRV3RuleSnapshot, calculateISRV3, effectiveISRV3Input, ISR_ACQUISITION_SCENARIOS, ISR_CALCULATION_MODES, ISR_V3_CALCULATION_REVISION, type ISRV3Input, type ISRV3Result } from '../domain/isrV3Engine';
import { applyISRProposal, describeISRProposal, normalizeISRExtractionFields } from '../domain/isrProposal';
import { canonicalExtractedValue } from '../domain/documentExtraction';
import { interpretISROperationWithAI } from './isrOperationInterpretation.service';
import { aiGateway, type AiGatewayExecutor } from '../platform/aiGateway.runtime';
import { comparecienteObjectWhere } from './objectAccess.service';
import { FunctionalDocumentRenderError, renderConfiguredFunctionalDocument } from './functionalDocumentRenderer.service';
import { buildFiscalExportPayload, calculateAdditionalTax, calculateReferredValue, calculateSurcharges, validateFiscalExportProfile, type FiscalReferenceSnapshot, type PriorPrincipalPayment } from '../domain/isrFiscalUtilities';

type AuthUser = NonNullable<Request['user']>;
type Db = typeof prisma;

const elevated = (user: AuthUser) => ['DIRECCION', 'ADMINISTRACION', 'CONSULTA'].includes(user.rol);
const canAuthorizeManualTariff = (user: AuthUser) => ['DIRECCION', 'ADMINISTRACION'].includes(user.rol);
export const isrObjectWhere = (user: AuthUser) => elevated(user) ? {} : {
  OR: [
    { creado_por_id: user.id },
    { expediente: expedienteAccessWhere(user) },
  ],
};

const json = (value: unknown) => value as Prisma.InputJsonValue;
const moneyString = (value: unknown) => value == null ? '' : typeof (value as any)?.toFixed === 'function' ? (value as any).toFixed(2) : String(value);
const textValue = (value: unknown) => typeof value === 'string' ? value.trim() : '';
const isV3Input = (value: unknown): value is ISRV3Input => Boolean(value && typeof value === 'object' && (value as Record<string, unknown>).schemaVersion === 3);
const dateValue = (value: unknown) => value instanceof Date && !Number.isNaN(value.getTime()) ? value.toISOString().slice(0, 10) : textValue(value).slice(0, 10);
const stableValue = (value: unknown): unknown => Array.isArray(value)
  ? value.map(stableValue)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.entries(value as Record<string, unknown>).sort(([left], [right]) => left.localeCompare(right)).map(([key, entry]) => [key, stableValue(entry)]))
    : value;
const safeInput = (value: unknown): ISRCalculationInput => {
  const raw = (value || {}) as Partial<ISRCalculationInput>;
  if (isV3Input(raw)) {
    if (!Array.isArray(raw.parties) || !Array.isArray(raw.deductions) || !raw.values || !raw.property || !raw.act) throw new ISRValidationError('ISR_INPUT_INVALID', 'El borrador fiscal está incompleto o tiene formato inválido.');
    if (raw.calculationMode !== undefined && !ISR_CALCULATION_MODES.includes(raw.calculationMode)) throw new ISRValidationError('ISR_MODE_INVALID', 'Selecciona una modalidad ISR válida.', 'calculationMode');
    if (raw.acquisitionScenario !== undefined && !ISR_ACQUISITION_SCENARIOS.includes(raw.acquisitionScenario)) throw new ISRValidationError('ISR_ACQUISITION_SCENARIO_INVALID', 'Selecciona un supuesto de adquisición válido.', 'acquisitionScenario');
    return structuredClone(raw) as unknown as ISRCalculationInput;
  }
  const exercise = Number(raw.taxYear) || new Date().getFullYear();
  const operationType = raw.operationType || 'ENAJENACION_INMUEBLE';
  const base = defaultInput(exercise, operationType);
  return {
    ...base, ...raw,
    taxpayer: { ...base.taxpayer, ...(raw.taxpayer || {}) },
    property: { ...base.property, ...(raw.property || {}) },
    operation: raw.operation ? {
      ...base.operation!, ...raw.operation,
      notary: { ...base.operation!.notary, ...(raw.operation.notary || {}) },
      reportingMetadata: { ...base.operation!.reportingMetadata, ...(raw.operation.reportingMetadata || {}) },
    } : base.operation,
    sourceContext: raw.sourceContext ? {
      capturedAt: raw.sourceContext.capturedAt || new Date().toISOString(),
      expediente: raw.sourceContext.expediente,
      acts: Array.isArray(raw.sourceContext.acts) ? raw.sourceContext.acts : [],
      properties: Array.isArray(raw.sourceContext.properties) ? raw.sourceContext.properties : [],
      parties: Array.isArray(raw.sourceContext.parties) ? raw.sourceContext.parties : [],
    } : base.sourceContext,
    iva: { ...base.iva!, ...(raw.iva || {}) },
    deductions: Array.isArray(raw.deductions) ? raw.deductions : [],
    specialCases: Array.isArray(raw.specialCases) ? raw.specialCases : [],
  };
};

const defaultInput = (exercise: number, operationType: ISRCalculationInput['operationType']): ISRCalculationInput => ({
  operationType, taxYear: exercise,
  taxpayer: { fullName: '', rfc: '', curp: '', personType: 'FISICA', fiscalResidence: 'NO_CONFIRMADA', confirmed: false },
  property: { description: '', landAndConstructionSameAcquisitionDate: true },
  operation: { operationDate: '', operationTypeCode: '', instrumentTypeCode: '', deedNumber: '', notary: { number: '', name: '', state: '' }, propertyTypeCode: '', transmissionTypeCode: '', reportingMetadata: {}, source: 'MANUAL_CONFIRMED', confirmed: false },
  sourceContext: { capturedAt: new Date().toISOString(), acts: [], properties: [], parties: [] },
  iva: { applies: false, suggestedFromProperty: false, reviewNote: '' },
  acquisitionDate: '', saleDate: '', yearsElapsed: 1, salePrice: '', deductions: [],
  exemptionTreatment: 'PENDIENTE_REVISION', ordinaryCaseConfirmed: false, specialCases: [],
});

const statusFrom = (input: ISRCalculationInput, hadVersion: boolean) => {
  if (isV3Input(input)) return hadVersion ? 'CALCULADO' as const : 'LISTO_PARA_CALCULAR' as const;
  if (input.operationType !== 'ENAJENACION_INMUEBLE' || input.specialCases.length || input.exemptionTreatment === 'SOLICITADA' || input.iva?.applies) return 'REQUIERE_REVISION' as const;
  const complete = Boolean(input.taxpayer.fullName && input.taxpayer.rfc && input.taxpayer.confirmed && input.taxpayer.fiscalResidence === 'MEXICO' && input.property.description && input.acquisitionDate && input.saleDate && input.salePrice && input.ordinaryCaseConfirmed && input.exemptionTreatment === 'NO_APLICA_CONFIRMADO' && input.deductions.every((item) => !item.included || item.confirmed));
  if (hadVersion) return 'CALCULADO' as const;
  return complete ? 'LISTO_PARA_CALCULAR' as const : 'BORRADOR' as const;
};

const mapRuleSet = (record: any): ISRRuleSetSnapshot => ({
  id: record.id, key: record.clave, version: record.version, taxYear: record.ejercicio,
  operationType: record.tipo_operacion, jurisdiction: record.jurisdiccion,
  validFrom: record.vigencia_desde.toISOString().slice(0, 10), validTo: record.vigencia_hasta?.toISOString().slice(0, 10) || '9999-12-31',
  normativeSource: record.fuente_normativa, sourceUrl: record.fuente_url,
  yearsCap: Number(record.parametros?.years_cap || 20), rounding: 'HALF_UP_CENT',
  brackets: (record.rate_tables[0]?.brackets || []).map((bracket: any): ISRRateBracket => ({
    order: bracket.orden, lower: bracket.limite_inferior.toFixed(2), upper: bracket.limite_superior?.toFixed(2) ?? null,
    fixedFee: bracket.cuota_fija.toFixed(2), percentage: bracket.porcentaje.toFixed(6).replace(/0+$/, '').replace(/\.$/, ''),
  })),
});

const mapReferenceRevision = (record: any): NonNullable<ISRRuleSetSnapshot['referenceTables']>[number] => ({
  id: record.id, type: record.reference_type, code: record.code, version: record.version,
  effectiveFrom: record.effective_from.toISOString().slice(0, 10), effectiveTo: record.effective_to?.toISOString().slice(0, 10) || null,
  value: record.value, sourceTitle: record.source_title, sourceUrl: record.source_url,
});

const inputSummary = (input: ISRCalculationInput | ISRV3Input) => {
  if (!isV3Input(input)) return {
    contribuyente_nombre: input.taxpayer.fullName.trim() || null,
    contribuyente_rfc: input.taxpayer.rfc.trim().toUpperCase() || null,
    inmueble_descripcion: input.property.description.trim() || null,
  };
  const parties = input.parties.filter(party => party.role === (input.calculationMode === 'SOLO_ADQUISICION' ? 'ADQUIRENTE' : 'ENAJENANTE'));
  return {
    contribuyente_nombre: parties.map(party => party.name.trim()).filter(Boolean).join('; ') || null,
    contribuyente_rfc: parties.length === 1 ? parties[0].rfc?.trim().toUpperCase() || null : null,
    inmueble_descripcion: input.property.otherDescription?.trim() || null,
  };
};

export class ISRService {
  constructor(private readonly db: Db = prisma, private readonly gateway: AiGatewayExecutor = aiGateway) {}

  async resources(user: AuthUser, legalDate?: string) {
    const parsedDate = legalDate ? new Date(`${legalDate}T12:00:00Z`) : new Date();
    if (Number.isNaN(parsedDate.getTime())) throw new ISRValidationError('FISCAL_RESOURCE_DATE_INVALID', 'La fecha de consulta fiscal no es válida.', 'legal_date');
    const [references, exportProfiles, ruleSets, acts] = await Promise.all([
      this.db.fiscalReferenceRevision.findMany({
        where: {
          organization_id: user.organizationId,
          verification_status: 'VERIFICADA',
          effective_from: { lte: parsedDate },
          OR: [{ effective_to: null }, { effective_to: { gte: parsedDate } }],
        },
        orderBy: [{ reference_type: 'asc' }, { code: 'asc' }, { version: 'desc' }],
      }),
      this.db.fiscalExportProfile.findMany({
        where: {
          organization_id: user.organizationId,
          active: true,
          verification_status: 'VERIFICADA',
          valid_from: { lte: parsedDate },
          OR: [{ valid_to: null }, { valid_to: { gte: parsedDate } }],
        },
        orderBy: [{ target: 'asc' }, { code: 'asc' }, { version: 'desc' }],
      }),
      this.db.fiscalRuleSet.findMany({
        where: { activo: true, vigencia_desde: { lte: parsedDate }, OR: [{ vigencia_hasta: null }, { vigencia_hasta: { gte: parsedDate } }] },
        orderBy: [{ ejercicio: 'desc' }, { clave: 'asc' }, { version: 'desc' }],
        select: { id: true, clave: true, version: true, ejercicio: true, tipo_operacion: true, jurisdiccion: true, vigencia_desde: true, vigencia_hasta: true, fuente_normativa: true, fuente_url: true },
      }),
      this.db.tipoActo.findMany({
        where: { activo: true, archived_at: null, OR: [{ organization_id: user.organizationId }, { organization_id: null }] },
        select: { id: true, nombre: true, descripcion: true, codigo_catalogo: true },
        orderBy: { nombre: 'asc' },
      }),
    ]);
    const catalogs = exportProfiles.reduce<Record<string, Array<{ code: string; label: string }>>>((result, profile) => {
      const definition = profile.definition as Record<string, unknown>;
      const configured = definition.catalogs && typeof definition.catalogs === 'object' ? definition.catalogs as Record<string, unknown> : {};
      for (const [name, entries] of Object.entries(configured)) {
        if (!Array.isArray(entries)) continue;
        const current = result[name] || [];
        for (const entry of entries) {
          if (!entry || typeof entry !== 'object') continue;
          const code = String((entry as Record<string, unknown>).code || '').trim();
          const label = String((entry as Record<string, unknown>).label || code).trim();
          if (code && !current.some((item) => item.code === code)) current.push({ code, label });
        }
        result[name] = current;
      }
      return result;
    }, {});
    return {
      legal_date: parsedDate.toISOString().slice(0, 10),
      references: references.map((record) => this.fiscalReference(record)),
      export_profiles: exportProfiles.map((profile) => ({
        id: profile.id, code: profile.code, name: profile.name, target: profile.target,
        version: profile.version, definition: profile.definition, authority: profile.authority,
        validFrom: profile.valid_from?.toISOString().slice(0, 10) || null,
        validTo: profile.valid_to?.toISOString().slice(0, 10) || null,
        serialization: profile.serialization, validationRules: profile.validation_rules,
        sourceTitle: profile.source_title, sourceUrl: profile.source_url,
      })),
      rule_sets: ruleSets.map((rule) => ({
        id: rule.id, key: rule.clave, version: rule.version, taxYear: rule.ejercicio,
        operationType: rule.tipo_operacion, jurisdiction: rule.jurisdiccion,
        validFrom: rule.vigencia_desde.toISOString().slice(0, 10), validTo: rule.vigencia_hasta?.toISOString().slice(0, 10) || null,
        normativeSource: rule.fuente_normativa, sourceUrl: rule.fuente_url,
      })),
      acts: acts.map((act) => ({ id: act.id, name: act.nombre, description: act.descripcion, catalogCode: act.codigo_catalogo })),
      catalogs,
    };
  }

  async searchPostalCodes(query: string) {
    const term = query.trim();
    if (term.length < 2) return { source: null, data: [] };
    const latest = await this.db.postalCodeCatalog.findFirst({
      orderBy: [{ source_updated_at: 'desc' }, { imported_at: 'desc' }],
      select: { source_version: true, source_updated_at: true, source_url: true },
    });
    if (!latest) return { source: null, data: [] };
    const data = await this.db.postalCodeCatalog.findMany({
      where: {
        source_version: latest.source_version,
        OR: [
          { postal_code: { startsWith: term } },
          { settlement: { contains: term, mode: 'insensitive' } },
          { municipality: { contains: term, mode: 'insensitive' } },
          { state: { contains: term, mode: 'insensitive' } },
        ],
      },
      orderBy: [{ postal_code: 'asc' }, { settlement: 'asc' }],
      take: 30,
    });
    return {
      source: { version: latest.source_version, updated_at: latest.source_updated_at.toISOString().slice(0, 10), url: latest.source_url },
      data: data.map((item) => ({
        id: item.id, postal_code: item.postal_code, settlement: item.settlement,
        settlement_type: item.settlement_type, municipality: item.municipality,
        state: item.state, city: item.city, zone: item.zone,
      })),
    };
  }

  private fiscalReference(record: any): FiscalReferenceSnapshot {
    return {
      id: record.id, type: record.reference_type, code: record.code, version: record.version,
      effectiveFrom: record.effective_from.toISOString().slice(0, 10), effectiveTo: record.effective_to?.toISOString().slice(0, 10) || null,
      value: record.value as Record<string, unknown>, sourceTitle: record.source_title, sourceUrl: record.source_url,
    };
  }

  async referredValue(user: AuthUser, body: Record<string, unknown>) {
    const reference = await this.db.fiscalReferenceRevision.findFirst({ where: { id: String(body.reference_id || ''), organization_id: user.organizationId, verification_status: 'VERIFICADA' } });
    if (!reference) throw new ISRValidationError('FISCAL_REFERENCE_NOT_VERIFIED', 'La referencia fiscal no existe o no está verificada.', 'reference_id');
    const result = calculateReferredValue({ amount: String(body.amount || ''), factor: String(body.factor || (reference.value as any)?.factor || ''), valuationDate: String(body.valuation_date || ''), targetDate: String(body.target_date || ''), reference: this.fiscalReference(reference) });
    await this.db.auditLog.create({ data: { organization_id: user.organizationId, user_id: user.id, accion: 'CALCULAR_VALOR_REFERIDO_ISR', entidad: 'FiscalReferenceRevision', entidad_id: reference.id, detalles: json({ reference_id: reference.id, result }) } });
    return result;
  }

  async surcharges(user: AuthUser, body: Record<string, unknown>) {
    if (!user.permissions.includes('isr.calculate')) throw new ISRValidationError('ISR_SURCHARGES_PERMISSION_DENIED', 'No tienes permiso para calcular accesorios.', undefined, 403);
    let principal = String(body.principal || ''), originDate = String(body.origin_date || '');
    let source: { calculationId: string; versionId: string; version: number; partyId: string; obligation: 'ENAJENACION' | 'ADQUISICION' } | null = null;
    if (body.calculation_id) {
      const calc = await this.get(user, String(body.calculation_id)); const version = calc.versiones[0];
      if (!version || calc.datos_modificados || Number(body.expected_version) !== version.version) throw new ISRValidationError('ISR_STALE_VERSION', 'Calcula o recarga la versión vigente antes de estimar accesorios.', undefined, 409);
      const input = version.input_snapshot as unknown as ISRV3Input, result = version.result as unknown as ISRV3Result;
      if (input.schemaVersion !== 3 || result.schemaVersion !== 3) throw new ISRValidationError('ISR_V3_CALCULATION_REQUIRED', 'Selecciona una determinación v3 vigente.', undefined, 409);
      const obligation = body.obligation ?? 'ENAJENACION';
      if (obligation !== 'ENAJENACION' && obligation !== 'ADQUISICION') throw new ISRValidationError('ISR_SURCHARGE_OBLIGATION_INVALID', 'Selecciona una obligación federal de ISR válida.', 'obligation');
      const party = (obligation === 'ADQUISICION' ? result.acquisitionISR : result.saleISR)?.find(item => item.partyId === String(body.party_id || ''));
      if (obligation === 'ENAJENACION' && party?.distribution?.status === 'PENDIENTE_INFORMACION') throw new ISRValidationError('ISR_SURCHARGE_PRINCIPAL_REQUIRED', 'Determina antes el remanente federal del enajenante.');
      const amount = obligation === 'ENAJENACION' && party?.distribution?.status === 'DETERMINADO' ? party.distribution.federalRemainder : party?.amount;
      if (!party || amount == null || !new Prisma.Decimal(amount).gt(0)) throw new ISRValidationError('ISR_SURCHARGE_PRINCIPAL_REQUIRED', 'Selecciona una obligación con principal federal determinado mayor que cero.');
      principal = amount; originDate = input.operationDate;
      source = { calculationId: calc.id, versionId: version.id, version: version.version, partyId: party.partyId, obligation };
    }
    const dueDate = String(body.due_date || ''); const paymentDate = String(body.payment_date || '');
    const due = new Date(`${dueDate}T00:00:00Z`); const paid = new Date(`${paymentDate}T00:00:00Z`);
    if (Number.isNaN(due.getTime()) || Number.isNaN(paid.getTime())) throw new ISRValidationError('SURCHARGE_DATE_INVALID', 'Confirma vencimiento y fecha de pago.', 'payment_date');
    const references = paid > due ? await this.db.fiscalReferenceRevision.findMany({ where: { organization_id: user.organizationId, reference_type: { in: ['RECARGO', 'INPC', 'ISR_SURCHARGE_POLICY'] }, verification_status: 'VERIFICADA', effective_from: { lte: paid }, OR: [{ effective_to: null }, { effective_to: { gte: due } }] } }) : [];
    const priorPayments = body.prior_payments as PriorPrincipalPayment[] | undefined;
    const result = calculateSurcharges({ principal, originDate, dueDate, paymentDate, monthlyRates: references.map((record) => this.fiscalReference(record)), priorPayments });
    await this.db.auditLog.create({ data: { organization_id: user.organizationId, user_id: user.id, accion: 'CALCULAR_RECARGOS_ISR', entidad: source ? 'CalculoISR' : 'FiscalReferenceRevision', entidad_id: source?.calculationId || references[0]?.id || crypto.randomUUID(), detalles: json({ reference_ids: references.map((item) => item.id), source, due_date: dueDate, hypothetical_payment_date: paymentDate, prior_principal_payments: priorPayments || [], original_calculation_modified: false, result }) } });
    return { ...result, source, originalCalculationModified: false };
  }

  async additionalTax(user: AuthUser, body: Record<string, unknown>) {
    const reference = await this.db.fiscalReferenceRevision.findFirst({ where: { id: String(body.reference_id || ''), organization_id: user.organizationId, verification_status: 'VERIFICADA', reference_type: { in: ['ADQUISICION', 'IVA'] } } });
    if (!reference) throw new ISRValidationError('ADDITIONAL_TAX_REFERENCE_REQUIRED', 'La regla fiscal no existe o no está verificada.', 'reference_id');
    const result = calculateAdditionalTax({ taxableBase: String(body.taxable_base || ''), reference: this.fiscalReference(reference) });
    await this.db.auditLog.create({ data: { organization_id: user.organizationId, user_id: user.id, accion: 'CALCULAR_IMPUESTO_ADICIONAL_ISR', entidad: 'FiscalReferenceRevision', entidad_id: reference.id, detalles: json({ reference_id: reference.id, result }) } });
    return result;
  }

  async validateExport(user: AuthUser, id: string, profileId: string) {
    const current = await this.get(user, id); const latest = current.versiones[0];
    if (!latest) throw new ISRValidationError('ISR_CALCULATION_REQUIRED', 'Calcula una versión antes de validar la exportación.', undefined, 409);
    const input = safeInput(latest.input_snapshot);
    const legalDate = new Date(`${input.saleDate}T12:00:00Z`);
    const profile = await this.db.fiscalExportProfile.findFirst({ where: {
      id: profileId, organization_id: user.organizationId, active: true, verification_status: 'VERIFICADA',
      valid_from: { lte: legalDate }, OR: [{ valid_to: null }, { valid_to: { gte: legalDate } }],
    } });
    if (!profile) throw new ISRValidationError('EXPORT_PROFILE_NOT_FOUND', 'El perfil de salida no existe o no está activo.', undefined, 404);
    const definition = profile.definition as Record<string, unknown>;
    const validation = validateFiscalExportProfile({ calculation: latest.result, input: latest.input_snapshot }, { code: profile.code, version: profile.version, target: profile.target, fields: Array.isArray(definition.fields) ? definition.fields as any : [], catalogs: definition.catalogs && typeof definition.catalogs === 'object' ? definition.catalogs as any : {} });
    const metadata = { authority: profile.authority, validFrom: profile.valid_from?.toISOString().slice(0, 10) || null, validTo: profile.valid_to?.toISOString().slice(0, 10) || null, sourceTitle: profile.source_title, sourceUrl: profile.source_url, serialization: profile.serialization };
    await this.db.auditLog.create({ data: { organization_id: user.organizationId, user_id: user.id, accion: 'VALIDAR_EXPORTACION_FISCAL', entidad: 'CalculoISR', entidad_id: id, detalles: json({ profile_id: profile.id, calculation_version: latest.version, validation, metadata }) } });
    return { ...validation, metadata };
  }

  async exportData(user: AuthUser, id: string, profileId: string) {
    const current = await this.get(user, id); const latest = current.versiones[0];
    if (!latest) throw new ISRValidationError('ISR_CALCULATION_REQUIRED', 'Calcula una versión antes de preparar la exportación.', undefined, 409);
    const input = safeInput(latest.input_snapshot);
    const legalDate = new Date(`${input.saleDate}T12:00:00Z`);
    const profile = await this.db.fiscalExportProfile.findFirst({ where: {
      id: profileId, organization_id: user.organizationId, active: true, verification_status: 'VERIFICADA',
      valid_from: { lte: legalDate }, OR: [{ valid_to: null }, { valid_to: { gte: legalDate } }],
    } });
    if (!profile) throw new ISRValidationError('EXPORT_PROFILE_NOT_FOUND', 'No existe un perfil verificado y vigente para la fecha de la operación.', undefined, 404);
    const definition = profile.definition as Record<string, unknown>;
    const payload = buildFiscalExportPayload({ calculation: latest.result, input: latest.input_snapshot }, { code: profile.code, version: profile.version, target: profile.target, fields: Array.isArray(definition.fields) ? definition.fields as any : [], catalogs: definition.catalogs && typeof definition.catalogs === 'object' ? definition.catalogs as any : {} });
    const reproducible = stableValue({
      calculation: { id: current.id, folio: current.folio, version: latest.version },
      ...payload,
      profile: { id: profile.id, code: profile.code, version: profile.version, target: profile.target, authority: profile.authority, validFrom: profile.valid_from?.toISOString().slice(0, 10) || null, validTo: profile.valid_to?.toISOString().slice(0, 10) || null, sourceTitle: profile.source_title, sourceUrl: profile.source_url, serialization: profile.serialization },
    });
    const serialized = JSON.stringify(reproducible);
    const checksum = crypto.createHash('sha256').update(serialized).digest('hex');
    await this.db.auditLog.create({ data: { organization_id: user.organizationId, user_id: user.id, accion: 'PREPARAR_EXPORTACION_FISCAL', entidad: 'CalculoISR', entidad_id: id, detalles: json({ profile_id: profile.id, calculation_version: latest.version, checksum_sha256: checksum }) } });
    return { payload: reproducible, checksum_sha256: checksum, mime_type: 'application/json', file_name: `${current.folio}_${profile.target}_${profile.code}_V${profile.version}.json` };
  }

  private async expedienteInput(db: any, user: AuthUser, expedienteId: string) {
    const expediente = await db.expediente.findFirst({
      where: { id: expedienteId, organization_id: user.organizationId, archived_at: null, ...expedienteAccessWhere(user) },
      include: {
        actos: { where: { estatus: 'ACTIVO' }, include: { tipo_acto: { select: { id: true, codigo_catalogo: true, nombre: true } } }, orderBy: { created_at: 'asc' } },
        predios: { where: { estatus: 'ACTIVO' }, include: { predio: { include: { colindancias: { orderBy: { orden: 'asc' } } } }, actos: { where: { estatus: 'ACTIVO' }, select: { expediente_acto_id: true } } }, orderBy: { created_at: 'asc' } },
        comparecientes: { where: { estatus: 'ACTIVO', archived_at: null }, include: { caracter: { select: { nombre: true } }, expedienteActo: { select: { id: true } }, compareciente: { include: { personaFisica: true, personaMoral: true } } }, orderBy: [{ orden_comparecencia: 'asc' }, { created_at: 'asc' }] },
        notaria: { select: { id: true, nombre: true, numero_notaria: true, entidad_federativa: true } },
      },
    });
    if (!expediente) throw new ISRValidationError('EXPEDIENT_ACCESS_DENIED', 'No tienes acceso al expediente seleccionado.', undefined, 403);
    const capturedAt = new Date().toISOString();
    const properties = expediente.predios.map((link: any) => ({
      relationId: link.id, predioId: link.predio_id, actIds: link.actos.map((item: any) => item.expediente_acto_id),
      version: link.predio.version, label: link.predio.apodo || link.predio.ubicacion_texto || link.predio.clave_catastral || 'Inmueble',
      description: link.predio.descripcion || link.predio.ubicacion_texto || '',
      addressText: link.predio.ubicacion_texto || [link.predio.calle, link.predio.numero_exterior, link.predio.numero_interior, link.predio.colonia, link.predio.localidad, link.predio.municipio, link.predio.estado, link.predio.codigo_postal].filter(Boolean).join(', '),
      cadastralKey: link.predio.clave_catastral || '', propertyTaxAccount: link.predio.cuenta_predial || '', realEstateFolio: link.predio.folio_real || '',
      registryData: link.predio.datos_registrales && typeof link.predio.datos_registrales === 'object' && !Array.isArray(link.predio.datos_registrales) ? link.predio.datos_registrales : undefined,
      countryCode: link.predio.pais || '',
      boundaries: link.predio.colindancias.map((boundary: any) => ({ order: boundary.orden, reference: boundary.referencia || '', measurement: moneyString(boundary.medida), unit: boundary.unidad || '', neighbor: boundary.colindante || '', description: boundary.descripcion || '' })),
      landSurfaceM2: moneyString(link.predio.superficie_terreno_m2), constructionSurfaceM2: moneyString(link.predio.superficie_construccion_m2),
      commercialConstructionSurfaceM2: moneyString(link.predio.superficie_construccion_comercial_m2),
      cadastralValue: moneyString(link.predio.valor_catastral), appraisalValue: moneyString(link.predio.valor_avaluo),
      operationValue: moneyString(link.predio.valor_operacion),
      ivaSuggested: Boolean(link.predio.superficie_construccion_comercial_m2 && Number(link.predio.superficie_construccion_comercial_m2) > 0),
    }));
    const parties = expediente.comparecientes.map((link: any) => {
      const physical = link.compareciente.personaFisica; const moral = link.compareciente.personaMoral;
      return {
        relationId: link.id, comparecienteId: link.compareciente_id, actId: link.expediente_acto_id || null,
        role: link.caracter?.nombre || 'Compareciente', name: physical?.nombre_completo_calculado || moral?.razon_social || link.compareciente.nombre_busqueda,
        personType: link.compareciente.tipo_persona, rfc: physical?.rfc || moral?.rfc || '', curp: physical?.curp || '',
        nationality: physical?.nacionalidad || moral?.nacionalidad || '', fiscalResidence: 'NO_CONFIRMADA' as const,
        participationPercentage: moneyString(link.participacion_porcentaje), validated: Boolean(link.datos_validados),
      };
    });
    const firstProperty = properties[0]; const firstParty = parties.find((item: any) => item.personType === 'FISICA') || parties[0];
    const input = defaultInput(new Date().getFullYear(), 'ENAJENACION_INMUEBLE');
    input.sourceContext = {
      capturedAt, expediente: { id: expediente.id, number: expediente.numero_pravia, version: expediente.version },
      acts: expediente.actos.map((item: any) => ({ id: item.id, typeId: item.tipo_acto_id, name: item.tipo_acto.nombre })), properties, parties,
    };
    const operationData = expediente.datos_operacion && typeof expediente.datos_operacion === 'object' && !Array.isArray(expediente.datos_operacion) ? expediente.datos_operacion as Record<string, unknown> : {};
    input.operation = {
      operationDate: dateValue(expediente.fecha_escritura),
      operationTypeCode: expediente.actos[0]?.tipo_acto.codigo_catalogo || '',
      instrumentTypeCode: textValue(operationData.tipo_instrumento || operationData.instrumento_tipo || operationData.instrumentTypeCode),
      deedNumber: expediente.numero_escritura || '',
      notary: { id: expediente.notaria?.id, number: expediente.notaria?.numero_notaria || expediente.numero_notaria || '', name: expediente.notaria?.nombre || '', state: expediente.notaria?.entidad_federativa || '' },
      propertyTypeCode: textValue(operationData.tipo_inmueble || operationData.propertyTypeCode),
      transmissionTypeCode: textValue(operationData.tipo_transmision || operationData.transmissionTypeCode),
      reportingMetadata: { operationReference: textValue(operationData.referencia_operacion || operationData.operationReference), noticeReference: textValue(operationData.referencia_aviso || operationData.noticeReference) },
      source: 'EXPEDIENTE_SNAPSHOT', confirmed: false,
    };
    input.property = {
      ...input.property, sourcePredioId: firstProperty?.predioId, description: firstProperty?.description || String((expediente.datos_operacion as any)?.inmueble || ''),
      addressText: firstProperty?.addressText, cadastralKey: firstProperty?.cadastralKey, propertyTaxAccount: firstProperty?.propertyTaxAccount,
      realEstateFolio: firstProperty?.realEstateFolio, registryData: firstProperty?.registryData, countryCode: firstProperty?.countryCode, boundaries: firstProperty?.boundaries,
      landSurfaceM2: firstProperty?.landSurfaceM2, constructionSurfaceM2: firstProperty?.constructionSurfaceM2,
      commercialConstructionSurfaceM2: firstProperty?.commercialConstructionSurfaceM2, cadastralValue: firstProperty?.cadastralValue,
      appraisalValue: firstProperty?.appraisalValue, operationValue: firstProperty?.operationValue,
    };
    input.salePrice = moneyString(expediente.valor_operacion) || firstProperty?.operationValue || '';
    input.iva = { applies: false, suggestedFromProperty: properties.some((item: any) => item.ivaSuggested), reviewNote: '' };
    if (firstParty) input.taxpayer = { fullName: firstParty.name, rfc: firstParty.rfc, curp: firstParty.curp, personType: firstParty.personType, fiscalResidence: firstParty.fiscalResidence, confirmed: false };
    return { expediente, input };
  }

  async list(user: AuthUser, query: Record<string, unknown>) {
    const search = String(query.search || '').trim();
    const page = Math.max(1, Number(query.page) || 1); const pageSize = Math.min(100, Math.max(1, Number(query.pageSize) || 20));
    const where: any = {
      organization_id: user.organizationId, archived_at: null, ...isrObjectWhere(user),
      ...(query.expediente_id ? { expediente_id: String(query.expediente_id) } : {}),
      ...(query.tipo_operacion ? { tipo_operacion: query.tipo_operacion } : {}),
      ...(query.estado ? { estado: query.estado } : {}),
      ...(query.ejercicio ? { ejercicio: Number(query.ejercicio) } : {}),
      ...(search ? { OR: [
        { folio: { contains: search, mode: 'insensitive' } }, { contribuyente_nombre: { contains: search, mode: 'insensitive' } },
        { contribuyente_rfc: { contains: search, mode: 'insensitive' } }, { inmueble_descripcion: { contains: search, mode: 'insensitive' } },
        { expediente: { numero_pravia: { contains: search, mode: 'insensitive' } } },
      ] } : {}),
    };
    const [items, total, calculated, pending] = await Promise.all([
      this.db.calculoISR.findMany({ where, orderBy: { created_at: query.order === 'oldest' ? 'asc' : 'desc' }, skip: (page - 1) * pageSize, take: pageSize, include: { expediente: { select: { id: true, numero_pravia: true } }, versiones: { orderBy: { version: 'desc' }, take: 1, select: { result: true } } } }),
      this.db.calculoISR.count({ where }), this.db.calculoISR.count({ where: { ...where, estado: 'CALCULADO' } }),
      this.db.calculoISR.count({ where: { ...where, estado: { in: ['BORRADOR', 'REQUIERE_REVISION'] } } }),
    ]);
    return { data: items, meta: { page, pageSize, total }, kpis: { total, calculated, pending } };
  }

  async get(user: AuthUser, id: string) {
    const record = await this.db.calculoISR.findFirst({
      where: { id, organization_id: user.organizationId, archived_at: null, ...isrObjectWhere(user) },
      include: {
        expediente: { select: { id: true, numero_pravia: true, cliente_alias: true } },
        compareciente: { select: { id: true, nombre_busqueda: true } },
        versiones: { orderBy: { version: 'desc' } },
        documentos: { where: { estatus: 'ACTIVO', organization_id: user.organizationId, documento: { organization_id: user.organizationId } }, orderBy: { fecha_vinculo: 'desc' }, include: { documento: true } },
        propuestas: { where: { organization_id: user.organizationId }, orderBy: { extracted_at: 'desc' } },
      },
    });
    if (!record) throw new ISRValidationError('ISR_NOT_FOUND', 'El cálculo no existe o no está dentro de tu alcance.', undefined, 404);
    return { ...record, propuestas: record.propuestas.map((proposal) => ({ ...proposal, application: describeISRProposal(proposal.field_path) })) };
  }

  async create(user: AuthUser, body: Record<string, unknown>) {
    const exercise = Number(body.ejercicio) || new Date().getFullYear();
    const operationType = (body.tipo_operacion || 'ENAJENACION_INMUEBLE') as ISRCalculationInput['operationType'];
    const expedienteId = body.expediente_id ? String(body.expediente_id) : null;
    if (expedienteId) return (await this.openForExpediente(user, expedienteId, String(body.idempotency_key || ''))).data;
    const comparecienteId = body.compareciente_id ? String(body.compareciente_id) : null;
    let contribuyenteSnapshot: Prisma.InputJsonValue | undefined;
    let proposedInput = defaultInput(exercise, operationType);
    if (comparecienteId) {
      const compareciente = await this.db.compareciente.findFirst({ where: { id: comparecienteId, organization_id: user.organizationId, archived_at: null, ...comparecienteObjectWhere(user) }, include: { personaFisica: true, personaMoral: true } });
      if (!compareciente) throw new ISRValidationError('COMPARECIENTE_ACCESS_DENIED', 'No tienes acceso al compareciente seleccionado.', undefined, 403);
      const person = compareciente.personaFisica; const organization = compareciente.personaMoral;
      const taxpayer = { fullName: person?.nombre_completo_calculado || organization?.razon_social || compareciente.nombre_busqueda, rfc: person?.rfc || organization?.rfc || '', curp: person?.curp || '', personType: compareciente.tipo_persona, fiscalResidence: 'NO_CONFIRMADA', confirmed: false } as ISRCalculationInput['taxpayer'];
      proposedInput = { ...proposedInput, taxpayer };
      contribuyenteSnapshot = json({ compareciente_id: compareciente.id, captured_at: new Date().toISOString(), nombre: taxpayer.fullName, rfc: taxpayer.rfc, curp: taxpayer.curp, tipo_persona: taxpayer.personType });
    }
    const folio = `ISR-${exercise}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
    const idempotencyKey = String(body.idempotency_key || '').trim() || null;
    const record = await this.db.$transaction(async (tx) => {
      if (idempotencyKey) {
        const existing = await tx.calculoISR.findFirst({ where: { organization_id: user.organizationId, idempotency_key: idempotencyKey, archived_at: null } });
        if (existing) return existing;
      }
      const created = await tx.calculoISR.create({ data: { organization_id: user.organizationId, folio, tipo_operacion: operationType, estado: 'BORRADOR', ejercicio: exercise, expediente_id: null, compareciente_id: comparecienteId, contribuyente_snapshot: contribuyenteSnapshot, input_data: json(proposedInput), ...inputSummary(proposedInput), idempotency_key: idempotencyKey, creado_por_id: user.id, actualizado_por_id: user.id } });
      await tx.auditLog.create({ data: { organization_id: user.organizationId, user_id: user.id, accion: 'CREAR_CALCULO_ISR', entidad: 'CalculoISR', entidad_id: created.id, detalles: json({ folio, expediente_id: expedienteId }) } });
      return created;
    });
    return record;
  }

  async openForExpediente(user: AuthUser, expedienteId: string, idempotencyKey = '') {
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:isr001-open:${user.organizationId}:${expedienteId}`}))`);
      const { expediente, input } = await this.expedienteInput(tx, user, expedienteId);
      const existing = await tx.calculoISR.findFirst({ where: { organization_id: user.organizationId, expediente_id: expedienteId, archived_at: null }, orderBy: { created_at: 'asc' } });
      if (existing) return { data: existing, created: false, idempotent: true };
      const folio = `ISR-${input.taxYear}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`;
      const created = await tx.calculoISR.create({ data: {
        organization_id: user.organizationId, folio, tipo_operacion: input.operationType, estado: 'BORRADOR', ejercicio: input.taxYear,
        expediente_id: expedienteId, compareciente_id: null, input_data: json(input), ...inputSummary(input),
        idempotency_key: idempotencyKey.trim() || null, creado_por_id: user.id, actualizado_por_id: user.id,
      } });
      await tx.auditLog.create({ data: { organization_id: user.organizationId, user_id: user.id, accion: 'CREAR_CALCULO_ISR', entidad: 'CalculoISR', entidad_id: created.id, detalles: json({ folio, expediente_id: expedienteId, source: 'ISR-001', prefilled: true }) } });
      await tx.expedienteActividad.create({ data: { organization_id: user.organizationId, expediente_id: expediente.id, usuario_id: user.id, tipo: 'AUDITORIA', categoria: 'OPERACION', titulo: 'Cálculo ISR vinculado', descripcion: `Se creó y vinculó el cálculo ${folio}.`, metadatos: json({ source: 'ISR-001', action: 'OPEN_ISR', calculo_isr_id: created.id }), seccion_relacionada: 'isr', entidad_relacionada: 'CalculoISR', entidad_relacionada_id: created.id } });
      return { data: created, created: true, idempotent: false };
    });
  }

  async update(user: AuthUser, id: string, body: Record<string, unknown>) {
    const current = await this.get(user, id);
    const input = safeInput(body.input_data || current.input_data);
    if (input.taxYear !== current.ejercicio || (!isV3Input(input) && input.operationType !== current.tipo_operacion)) throw new ISRValidationError('IMMUTABLE_DISCRIMINATOR', 'El tipo de operación y el ejercicio no pueden cambiarse en este cálculo.');
    if (isV3Input(input)) {
      const v3 = input as unknown as ISRV3Input;
      const oldMasters = new Set(isV3Input(current.input_data) ? current.input_data.parties.map((party) => party.sourceComparecienteId).filter(Boolean) : []);
      for (const masterId of new Set(v3.parties.map((party) => party.sourceComparecienteId).filter((masterId): masterId is string => Boolean(masterId) && !oldMasters.has(masterId)))) {
        if (!user.permissions?.includes('comparecientes.read')) throw new ISRValidationError('COMPARECIENTE_ACCESS_DENIED', 'No tienes permiso de lectura de fichas maestras.', undefined, 403);
        const allowed = await this.db.compareciente.findFirst({ where: { id: masterId, organization_id: user.organizationId, archived_at: null, ...comparecienteObjectWhere(user) }, select: { id: true } });
        if (!allowed) throw new ISRValidationError('COMPARECIENTE_ACCESS_DENIED', 'No tienes acceso al compareciente seleccionado.', undefined, 403);
      }
    }
    if (body.expected_updated_at && new Date(String(body.expected_updated_at)).getTime() !== new Date(current.updated_at).getTime()) {
      throw new ISRValidationError('ISR_STALE_STATE', 'El cálculo cambió en otra sesión. Recarga antes de guardar.', undefined, 409);
    }
    if (body.expediente_id && String(body.expediente_id) !== current.expediente_id) {
      const allowed = await this.db.expediente.findFirst({ where: { id: String(body.expediente_id), organization_id: user.organizationId, archived_at: null, ...expedienteAccessWhere(user) }, select: { id: true } });
      if (!allowed) throw new ISRValidationError('EXPEDIENT_ACCESS_DENIED', 'No tienes acceso al expediente seleccionado.', undefined, 403);
    }
    if (body.compareciente_id && String(body.compareciente_id) !== current.compareciente_id) {
      const allowed = await this.db.compareciente.findFirst({ where: { id: String(body.compareciente_id), organization_id: user.organizationId, archived_at: null, ...comparecienteObjectWhere(user) }, select: { id: true } });
      if (!allowed) throw new ISRValidationError('COMPARECIENTE_ACCESS_DENIED', 'No tienes acceso al compareciente seleccionado.', undefined, 403);
    }
    const changed = JSON.stringify(current.input_data) !== JSON.stringify(input);
    const nextStatus = statusFrom(input, current.ultima_version > 0 && !changed);
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:isr001-calculate:${user.organizationId}:${id}`}))`);
      const nextExpedienteId = Object.prototype.hasOwnProperty.call(body, 'expediente_id') ? (body.expediente_id ? String(body.expediente_id) : null) : current.expediente_id;
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:isr001-link:${user.organizationId}:${nextExpedienteId || id}`}))`);
      const lockedCurrent = await tx.calculoISR.findFirst({ where: { id, organization_id: user.organizationId, archived_at: null, ...isrObjectWhere(user) }, select: { updated_at: true } });
      if (!lockedCurrent || new Date(lockedCurrent.updated_at).getTime() !== new Date(current.updated_at).getTime()) throw new ISRValidationError('ISR_STALE_STATE', 'El cálculo cambió en otra sesión. Recarga antes de guardar.', undefined, 409);
      if (nextExpedienteId && nextExpedienteId !== current.expediente_id) {
        const occupied = await tx.calculoISR.findFirst({ where: { organization_id: user.organizationId, expediente_id: nextExpedienteId, archived_at: null, id: { not: id } }, select: { id: true, folio: true } });
        if (occupied && body.replace_existing !== true) throw new ISRValidationError('ISR_EXPEDIENT_OCCUPIED', `El expediente ya tiene vinculado el cálculo ${occupied.folio}. Elige Reemplazar o Cancelar.`, undefined, 409);
        if (occupied) {
          await tx.calculoISR.update({ where: { id: occupied.id }, data: { expediente_id: null, actualizado_por_id: user.id } });
          await tx.auditLog.create({ data: { organization_id: user.organizationId, user_id: user.id, accion: 'REEMPLAZAR_VINCULO_EXPEDIENTE_ISR', entidad: 'CalculoISR', entidad_id: occupied.id, detalles: json({ expediente_id: nextExpedienteId, reemplazado_por_calculo_id: id }) } });
          await tx.expedienteActividad.create({ data: { organization_id: user.organizationId, expediente_id: nextExpedienteId, usuario_id: user.id, tipo: 'AUDITORIA', categoria: 'OPERACION', titulo: 'Cálculo ISR reemplazado', descripcion: `${occupied.folio} quedó desvinculado y se conserva en el módulo global.`, metadatos: json({ source: 'ISR-001', action: 'REPLACE_ISR', previous_calculo_isr_id: occupied.id, next_calculo_isr_id: id }), seccion_relacionada: 'isr', entidad_relacionada: 'CalculoISR', entidad_relacionada_id: id } });
        }
      }
      const updated = await tx.calculoISR.update({ where: { id }, data: { input_data: json(input), contribuyente_snapshot: body.contribuyente_snapshot ? json(body.contribuyente_snapshot) : undefined, compareciente_id: body.compareciente_id === null ? null : body.compareciente_id ? String(body.compareciente_id) : undefined, expediente_id: body.expediente_id === null ? null : body.expediente_id ? String(body.expediente_id) : undefined, ...inputSummary(input), estado: nextStatus, datos_modificados: current.ultima_version > 0 && changed, actualizado_por_id: user.id } });
      await tx.auditLog.create({ data: { organization_id: user.organizationId, user_id: user.id, accion: 'EDITAR_CALCULO_ISR', entidad: 'CalculoISR', entidad_id: id, valores_anteriores: json({ input_data: current.input_data }), valores_nuevos: json({ input_data: input }), detalles: json({ datos_modificados: changed }) } });
      if (Object.prototype.hasOwnProperty.call(body, 'expediente_id') && (body.expediente_id || null) !== current.expediente_id) {
        const nextExpedienteId = body.expediente_id ? String(body.expediente_id) : null;
        await tx.auditLog.create({ data: { organization_id: user.organizationId, user_id: user.id, accion: 'VINCULAR_EXPEDIENTE_ISR', entidad: 'CalculoISR', entidad_id: id, detalles: json({ expediente_anterior_id: current.expediente_id, expediente_nuevo_id: nextExpedienteId }) } });
        if (current.expediente_id) await tx.expedienteActividad.create({ data: { organization_id: user.organizationId, expediente_id: current.expediente_id, usuario_id: user.id, tipo: 'AUDITORIA', categoria: 'OPERACION', titulo: 'Cálculo ISR desvinculado', descripcion: `El cálculo ${current.folio} dejó de estar vinculado a este expediente.`, metadatos: json({ source: 'EXP-009', action: 'UNLINK_ISR', calculo_isr_id: id }), seccion_relacionada: 'isr', entidad_relacionada: 'CalculoISR', entidad_relacionada_id: id } });
        if (nextExpedienteId) await tx.expedienteActividad.create({ data: { organization_id: user.organizationId, expediente_id: nextExpedienteId, usuario_id: user.id, tipo: 'AUDITORIA', categoria: 'OPERACION', titulo: 'Cálculo ISR vinculado', descripcion: `Se vinculó el cálculo ${current.folio} al expediente.`, metadatos: json({ source: 'EXP-009', action: 'LINK_ISR', calculo_isr_id: id }), seccion_relacionada: 'isr', entidad_relacionada: 'CalculoISR', entidad_relacionada_id: id } });
      }
      return updated;
    });
  }

  async unlinkFromExpediente(user: AuthUser, id: string) {
    const current = await this.get(user, id);
    if (!current.expediente_id) return { data: current, idempotent: true };
    const updated = await this.update(user, id, { input_data: current.input_data, expediente_id: null, expected_updated_at: current.updated_at.toISOString() });
    return { data: updated, idempotent: false };
  }

  async calculate(user: AuthUser, id: string, options: { expectedVersion?: number; requestKey?: string } = {}) {
    await this.get(user, id);
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:isr001-calculate:${user.organizationId}:${id}`}))`);
      const current = await tx.calculoISR.findFirst({ where: { id, organization_id: user.organizationId, archived_at: null, ...isrObjectWhere(user) }, include: { versiones: { orderBy: { version: 'desc' } }, documentos: { where: { estatus: 'ACTIVO' }, select: { documento_id: true } } } });
      if (!current) throw new ISRValidationError('ISR_NOT_FOUND', 'El cálculo no existe o no está dentro de tu alcance.', undefined, 404);
      const requestKey = String(options.requestKey || '').trim();
      if (requestKey) {
        const prior = await tx.calculoISRVersion.findFirst({ where: { organization_id: user.organizationId, calculo_id: id, request_key: requestKey } });
        if (prior) return prior;
      }
      if (options.expectedVersion !== undefined && options.expectedVersion !== current.ultima_version) throw new ISRValidationError('ISR_STALE_VERSION', 'El cálculo cambió en otra sesión. Recarga antes de recalcular.', undefined, 409);
      const storedInput = current.input_data as unknown;
      const v3Input = isV3Input(storedInput) ? storedInput : null;
      const legacyInput = v3Input ? null : safeInput(storedInput);
      if (legacyInput?.criteria?.tariffSelection === 'MANUAL_AUTHORIZED') {
        if (!canAuthorizeManualTariff(user)) throw new ISRValidationError('MANUAL_TARIFF_PERMISSION_DENIED', 'Sólo Dirección o Administración pueden autorizar una tarifa manual.', 'criteria.tariffSelection', 403);
        if (!legacyInput.criteria.tariffRuleSetId || !legacyInput.criteria.reason?.trim()) throw new ISRValidationError('MANUAL_TARIFF_AUTHORIZATION_REQUIRED', 'La tarifa manual requiere ruleset y motivo trazables.', 'criteria.tariffSelection');
        legacyInput.criteria.authorizedBy = user.id;
        legacyInput.criteria.authorizedAt = new Date().toISOString();
      }
      const linkedDocumentIds = new Set(current.documentos.map((item) => item.documento_id));
      const excessDocument = v3Input?.calculationMode === 'EXCEDENTE_TERRENO' ? v3Input.landExcess?.supportDocumentId : undefined;
      if (excessDocument && !linkedDocumentIds.has(excessDocument)) throw new ISRValidationError('ISR_SUPPORT_DOCUMENT_INVALID', 'El documento que sustenta el excedente no está activo en este cálculo.', 'landExcess.supportDocumentId');
      for (const party of v3Input?.calculationMode === 'SOLO_ADQUISICION' ? [] : v3Input?.parties || []) {
        const agrarian = party.agrarianExemption;
        if (party.role === 'ENAJENANTE' && agrarian?.status === 'ACREDITADA' && [agrarian.titleDocumentId, agrarian.transferDocumentId].some(documentId => documentId && !linkedDocumentIds.has(documentId))) {
          throw new ISRValidationError('ISR_SUPPORT_DOCUMENT_INVALID', 'El título agrario y el instrumento de transmisión deben seguir activos en este cálculo.', `parties.${party.id}.agrarianExemption`);
        }
      }
      const missingSupport = legacyInput?.deductions.find((item) => item.included && (!item.supportDocumentId || !linkedDocumentIds.has(item.supportDocumentId)));
      if (missingSupport) throw new ISRValidationError('ISR_SUPPORT_DOCUMENT_INVALID', `El soporte de “${missingSupport.concept || 'la deducción'}” no está vinculado a este cálculo.`, `deductions.${missingSupport.id}`);
      const legalDate = v3Input ? v3Input.operationDate : legacyInput!.saleDate;
      const effectiveDay = new Date(`${legalDate}T00:00:00Z`);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(legalDate) || !Number.isFinite(+effectiveDay) || effectiveDay.toISOString().slice(0, 10) !== legalDate) throw new ISRValidationError('ISR_OPERATION_DATE_REQUIRED', 'Captura una fecha fiscal válida antes de calcular.', 'operationDate');
      const acquisitionOnly = v3Input?.calculationMode === 'SOLO_ADQUISICION';
      const ruleRecord = await tx.fiscalRuleSet.findFirst({ where: { ...(legacyInput?.criteria?.tariffSelection === 'MANUAL_AUTHORIZED' ? { id: legacyInput.criteria.tariffRuleSetId } : {}), ejercicio: current.ejercicio, tipo_operacion: current.tipo_operacion, activo: true, vigencia_desde: { lte: effectiveDay }, OR: [{ vigencia_hasta: null }, { vigencia_hasta: { gte: effectiveDay } }] }, include: { rate_tables: { include: { brackets: { orderBy: { orden: 'asc' } } } } } });
      if (!ruleRecord || !acquisitionOnly && !ruleRecord.rate_tables[0]?.brackets.length) throw new ISRValidationError('RULESET_NOT_FOUND', acquisitionOnly ? `Falta un conjunto normativo activo del ejercicio ${current.ejercicio} para versionar el cálculo.` : `No existe una tarifa confirmada para el ejercicio ${current.ejercicio}.`);
      const referenceRecords = await tx.fiscalReferenceRevision.findMany({
        where: {
          organization_id: user.organizationId, verification_status: 'VERIFICADA',
          effective_from: { lte: new Date(`${legalDate}T00:00:00Z`) },
          OR: [{ effective_to: null }, { effective_to: { gte: new Date(`${legalDate}T00:00:00Z`) } }],
        },
        orderBy: [{ reference_type: 'asc' }, { code: 'asc' }, { version: 'desc' }],
      });
      const rules = { ...mapRuleSet(ruleRecord), ...(acquisitionOnly ? { brackets: [] } : {}), referenceTables: referenceRecords.map(mapReferenceRevision) };
      if (legacyInput && (legacyInput.criteria || legacyInput.components?.length)) {
        const criteriaReference = rules.referenceTables.find((item) => item.type === 'CALCULATION_CRITERIA' && item.code === legacyInput.criteria?.referenceCode && String(item.version) === legacyInput.criteria?.version && item.effectiveFrom === legacyInput.criteria?.effectiveFrom && item.sourceUrl === legacyInput.criteria?.source);
        if (!criteriaReference) throw new ISRValidationError('CALCULATION_CRITERIA_NOT_VERIFIED', 'El criterio de cálculo no coincide con una revisión fiscal verificada y vigente.', 'criteria');
        const policy = criteriaReference.value as Record<string, unknown>;
        if (policy.adjustmentMethod !== legacyInput.criteria?.adjustmentMethod || policy.resolvedAdjustmentMethod !== legacyInput.criteria?.resolvedAdjustmentMethod || policy.tariffSelection !== legacyInput.criteria?.tariffSelection || policy.landLossOffsetsConstructionGain !== legacyInput.criteria?.landLossOffsetsConstructionGain) {
          throw new ISRValidationError('CALCULATION_CRITERIA_POLICY_MISMATCH', 'La política capturada no coincide con el contenido de la revisión fiscal verificada.', 'criteria');
        }
      }
      const requiredReferences = new Set((legacyInput?.components || []).flatMap((component) => component.acquisitions.filter((item) => item.adjustmentMethod !== 'MANUAL_CONFIRMED').map((item) => item.referenceCode || '')));
      for (const code of requiredReferences) {
        if (!code || !rules.referenceTables.some((item) => item.code === code)) throw new ISRValidationError('FISCAL_REFERENCE_NOT_VERIFIED', `La referencia fiscal ${code || 'solicitada'} no está verificada para la fecha de la operación.`, 'components');
      }
      const result = v3Input ? calculateISRV3(v3Input, buildISRV3RuleSnapshot(rules, legalDate)) : calculateISR(legacyInput!, rules); const version = current.ultima_version + 1;
      const effectiveInput = v3Input || legacyInput!;
      const created = await tx.calculoISRVersion.create({ data: { organization_id: user.organizationId, calculo_id: id, version, request_key: requestKey || null, rule_set_id: ruleRecord.id, input_snapshot: json(effectiveInput), ruleset_snapshot: json(v3Input ? buildISRV3RuleSnapshot(rules, legalDate) : rules), breakdown: json(result.breakdown), result: json(result), calculado_por_id: user.id } });
      await tx.calculoISR.update({ where: { id }, data: { estado: v3Input && (result as ISRV3Result).missing.length ? 'REQUIERE_REVISION' : 'CALCULADO', ultima_version: version, datos_modificados: false, actualizado_por_id: user.id } });
      const legacyResult = v3Input ? null : result as ReturnType<typeof calculateISR>;
      await tx.auditLog.create({ data: { organization_id: user.organizationId, user_id: user.id, accion: version === 1 ? 'GENERAR_CALCULO_ISR' : 'RECALCULAR_ISR', entidad: 'CalculoISR', entidad_id: id, detalles: json({ version, request_key: requestKey || null, ruleset: rules.version, engine: v3Input ? 'ISR-V3.0' : 'ISR-LEGACY', calculation_revision: v3Input ? ISR_V3_CALCULATION_REVISION : null, scope: v3Input ? acquisitionOnly ? 'SOLO_ADQUISICION' : 'ISR_ENAJENACION_ADQUISICION_IVA' : legacyResult!.scope, calculation_mode: v3Input?.calculationMode || null, provisionalFederalISR: legacyResult?.provisionalFederalISR || null, criteria_reference: legacyInput?.criteria?.referenceCode || null, criteria_version: legacyInput?.criteria?.version || null, adjustment_method: legacyInput?.criteria?.resolvedAdjustmentMethod || null, tariff_selection: legacyInput?.criteria?.tariffSelection || 'AUTO', tariff_authorized_by: legacyInput?.criteria?.authorizedBy || null }) } });
      return created;
    });
  }

  async generatePdf(user: AuthUser, id: string, options: { expectedVersion?: number; idempotencyKey?: string } = {}) {
    if (!user.permissions.includes('isr.calculate') || !user.permissions.includes('documentos.write')) {
      throw new ISRValidationError('ISR_PDF_PERMISSION_DENIED', 'No tienes permiso para generar la determinación fiscal.', undefined, 403);
    }
    const current = await this.get(user, id);
    const idempotencyKey = String(options.idempotencyKey || '').trim();
    if (!idempotencyKey || idempotencyKey.length > 160) throw new ISRValidationError('ISR_PDF_IDEMPOTENCY_REQUIRED', 'No fue posible identificar de forma segura esta generación.');
    const existing = current.documentos.find((item) => item.idempotency_key === idempotencyKey && item.estatus === 'ACTIVO');
    if (existing) return { data: existing.documento, idempotent: true };
    const latest = current.versiones[0];
    if (!latest || current.ultima_version < 1 || current.datos_modificados) throw new ISRValidationError('ISR_PDF_CALCULATION_REQUIRED', 'Calcula la versión vigente antes de generar el PDF.', undefined, 409);
    if (current.estado === 'REQUIERE_REVISION') throw new ISRValidationError('ISR_PDF_CALCULATION_PENDING', 'La versión aún requiere revisión y no puede emitirse como una determinación final.', undefined, 409);
    if (options.expectedVersion !== undefined && options.expectedVersion !== current.ultima_version) throw new ISRValidationError('ISR_STALE_VERSION', 'El cálculo cambió en otra sesión. Recarga antes de generar el PDF.', undefined, 409);
    const links = await this.db.catalogoArtefactoDestino.findMany({
      where: { organization_id: user.organizationId, destino: 'CALCULO_ISR_MEMORIA', activo: true, artefacto: { activo: true, versiones: { some: { activa: true, storage_key: { not: null } } } } },
      include: { artefacto: { include: { versiones: { where: { activa: true, storage_key: { not: null } }, orderBy: { version: 'desc' }, take: 1 } } } },
      orderBy: [{ predeterminado: 'desc' }, { created_at: 'asc' }],
    });
    const defaults = links.filter((item) => item.predeterminado);
    if (!links.length) throw new ISRValidationError('ISR_PDF_FORMAT_REQUIRED', 'Configura y activa el destino funcional “Memoria de cálculo ISR” antes de generar el PDF.', undefined, 409);
    if (defaults.length > 1 || (!defaults.length && links.length > 1)) throw new ISRValidationError('ISR_PDF_FORMAT_AMBIGUOUS', 'Existe más de un formato ISR aplicable y no hay un único predeterminado.', undefined, 409);
    const selected = defaults[0] || links[0];
    const artifact = selected.artefacto;
    const format = artifact.versiones[0];
    if (!format) throw new ISRValidationError('ISR_PDF_FORMAT_REQUIRED', 'El formato ISR configurado no tiene una versión activa.', undefined, 409);
    const formatSource = `CFG002:CALCULO_ISR_MEMORIA:${artifact.id}:V${format.version}`;
    const generatedAt = new Date();
    const rawInput = latest.input_snapshot as unknown;
    const v3Input = isV3Input(rawInput) ? rawInput : null;
    const input = v3Input ? null : safeInput(rawInput);
    const result = latest.result as unknown as ReturnType<typeof calculateISR> | ISRV3Result;
    const v3Result = v3Input && (result as ISRV3Result).schemaVersion === 3 ? result as ISRV3Result : null;
    const acquisitionOnly = v3Result?.calculationMode === 'SOLO_ADQUISICION';
    const sumKnown = (items: Array<string | null | undefined>) => items.some((item) => item === null || item === undefined)
      ? 'Pendiente de información' : items.reduce<Prisma.Decimal>((sum, item) => sum.plus(item!), new Prisma.Decimal(0)).toDecimalPlaces(2).toFixed(2);
    const sumAmounts = (items: ISRV3Result['saleISR']) => !items.length || items.every((item) => item.status === 'NO_APLICA') ? 'No aplica' : sumKnown(items.map((item) => item.amount));
    let rendered: Awaited<ReturnType<typeof renderConfiguredFunctionalDocument>>;
    try {
      rendered = await renderConfiguredFunctionalDocument(format, {
        'isr.folio': current.folio,
        'isr.version': current.ultima_version,
        'isr.fecha_generacion': generatedAt.toISOString().slice(0, 10),
        'isr.ejercicio': current.ejercicio,
        'isr.tipo_operacion': acquisitionOnly ? 'SOLO_ADQUISICION' : current.tipo_operacion,
        'isr.modalidad': v3Result?.calculationMode || '',
        'isr.valor_operacion': moneyString(v3Input?.values.operation ?? input?.salePrice),
        'isr.valor_enajenacion': acquisitionOnly ? 'No aplica' : moneyString(v3Input?.values.operation ?? input?.salePrice),
        'isr.costo_comprobado': acquisitionOnly ? 'No aplica' : moneyString(v3Result
          ? sumKnown(v3Result.saleISR.map((item) => item.acquisitionWorksheet?.updatedCost))
          : input?.deductions.find((item) => item.treatment === 'COSTO_ADQUISICION_ACTUALIZADO')?.updatedAmount || ''),
        'isr.costo_minimo': acquisitionOnly ? 'No aplica' : v3Result ? sumKnown(v3Result.saleISR.map((item) => item.acquisitionWorksheet?.minimumCost)) : '',
        'isr.costo_aplicado': acquisitionOnly ? 'No aplica' : v3Result ? sumKnown(v3Result.saleISR.map((item) => item.acquisitionWorksheet?.appliedCost)) : '',
        'isr.ganancia_fiscal': acquisitionOnly ? 'No aplica' : v3Result ? sumKnown(v3Result.saleISR.map((item) => item.taxableBase)) : '',
        'isr.pago_entidad_federativa': acquisitionOnly ? 'No aplica' : v3Result ? sumKnown(v3Result.saleISR.map((item) => item.distribution?.statePayment)) : '',
        'isr.remanente_federal': acquisitionOnly ? 'No aplica' : v3Result ? sumKnown(v3Result.saleISR.map((item) => item.distribution?.federalRemainder)) : '',
        'isr.hoja_trabajo': v3Result ? (acquisitionOnly ? v3Result.acquisitionISR : v3Result.saleISR).map((item) => ({ persona: item.partyName, adquisicion: item.acquisitionWorksheet, trazas: item.traces, distribucion: item.distribution })) : '',
        'isr.resultado': moneyString(v3Result ? sumAmounts(acquisitionOnly ? v3Result.acquisitionISR : v3Result.saleISR) : (result as any).provisionalFederalISR ?? (result as any).taxDue ?? ''),
        'isr.isr_enajenacion': v3Result ? sumAmounts(v3Result.saleISR) : moneyString((result as any).provisionalFederalISR ?? ''),
        'isr.isr_adquisicion': v3Result ? sumAmounts(v3Result.acquisitionISR) : '',
        'isr.iva': v3Result ? moneyString(v3Result.iva.amount) : '',
        'isr.motor_version': v3Result?.engineVersion || 'ISR-LEGACY',
        'isr.reglas_version': v3Result?.ruleVersion || (result as any).ruleSet?.version || (result as any).ruleSetVersion || '',
        'isr.datos_entrada': v3Input ? effectiveISRV3Input(v3Input) : input,
        'isr.desglose': (result as any).breakdown || result,
        'formato.fuente': formatSource,
      }, selected.mapeo_datos_json);
    } catch (error) {
      if (error instanceof FunctionalDocumentRenderError) throw new ISRValidationError(error.code, error.message, undefined, 422);
      throw error;
    }
    const buffer = rendered.buffer;
    const safeFolio = current.folio.replace(/[^a-zA-Z0-9_.-]/g, '_');
    const fileName = `Determinacion_ISR_${safeFolio}_V${current.ultima_version}.${rendered.extension}`;
    const storageKey = `organizations/${user.organizationId}/isr/${id}/determinaciones/${crypto.randomUUID()}_${fileName}`;
    await uploadFile(buffer, storageKey, rendered.mimeType);
    try {
      const created = await this.db.$transaction(async (tx) => {
        await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:isr001-pdf:${user.organizationId}:${id}`}))`);
        const concurrent = await tx.calculoISRDocumento.findFirst({ where: { organization_id: user.organizationId, calculo_id: id, idempotency_key: idempotencyKey, estatus: 'ACTIVO' }, include: { documento: true } });
        if (concurrent) return { data: concurrent.documento, idempotent: true, discardUpload: true };
        const locked = await tx.calculoISR.findFirst({ where: { id, organization_id: user.organizationId, archived_at: null, ...isrObjectWhere(user) }, select: { ultima_version: true, datos_modificados: true, expediente_id: true } });
        if (!locked || locked.ultima_version !== current.ultima_version || locked.datos_modificados) throw new ISRValidationError('ISR_STALE_VERSION', 'El cálculo cambió durante la generación. Recarga e intenta nuevamente.', undefined, 409);
        const document = await tx.documento.create({ data: {
          organization_id: user.organizationId, nombre_original: fileName, nombre_interno: `${crypto.randomUUID()}-${fileName}`,
          tipo: 'ISR_DETERMINACION', categoria: 'OTROS', storage_key: storageKey, mime_type: rendered.mimeType, size_bytes: buffer.length,
          checksum_sha256: crypto.createHash('sha256').update(buffer).digest('hex'), estatus: 'VIGENTE', subido_por_id: user.id,
          expediente_id: locked.expediente_id, datos_extraidos: json({ isr001: { calculo_id: id, version: current.ultima_version, format_source: formatSource, format_version_id: format.id, format_checksum: rendered.sourceChecksum, generated_at: generatedAt.toISOString() } }),
        } });
        await tx.calculoISRDocumento.create({ data: { organization_id: user.organizationId, calculo_id: id, documento_id: document.id, creado_por_id: user.id, idempotency_key: idempotencyKey, generated_from_version: current.ultima_version, format_source: formatSource } });
        if (locked.expediente_id) await tx.expedienteDocumento.create({ data: {
          organization_id: user.organizationId, expediente_id: locked.expediente_id, documento_id: document.id, tipo_vinculo: 'ISR_DETERMINACION', creado_por_id: user.id,
          origen: 'EXPEDIENTE', source_entity_type: 'CalculoISR', source_entity_id: id, source_context: 'DETERMINACION_ISR',
          source_key: `EXPEDIENTE:CalculoISR:${id}:${document.id}:ISR_DETERMINACION`, document_version: `ISR-${current.ultima_version}`,
          provenance: json({ source: 'ISR-001', calculo_isr_id: id, calculation_version: current.ultima_version, format_source: formatSource }),
        } });
        await tx.auditLog.create({ data: { organization_id: user.organizationId, user_id: user.id, accion: 'GENERAR_PDF_ISR', entidad: 'CalculoISR', entidad_id: id, detalles: json({ documento_id: document.id, version: current.ultima_version, format_source: formatSource }) } });
        if (locked.expediente_id) await tx.expedienteActividad.create({ data: { organization_id: user.organizationId, expediente_id: locked.expediente_id, usuario_id: user.id, tipo: 'AUDITORIA', categoria: 'DOCUMENTOS', titulo: 'Determinación ISR generada', descripcion: `Se generó la versión ${current.ultima_version} del cálculo ${current.folio}.`, metadatos: json({ source: 'ISR-001', action: 'GENERATE_ISR_PDF', calculo_isr_id: id, documento_id: document.id }), seccion_relacionada: 'documentos', entidad_relacionada: 'Documento', entidad_relacionada_id: document.id } });
        return { data: document, idempotent: false, discardUpload: false };
      });
      if (created.discardUpload) await deleteFile(storageKey).catch(() => undefined);
      return { data: created.data, idempotent: created.idempotent };
    } catch (error) {
      await deleteFile(storageKey).catch(() => undefined);
      throw error;
    }
  }

  async extract(user: AuthUser, id: string, options: { requestKey?: string } = {}) {
    const current = await this.get(user, id);
    const requestKey = String(options.requestKey || '').trim();
    if (!requestKey) throw new ISRValidationError('IDEMPOTENCY_REQUIRED', 'La extracción requiere una clave de idempotencia.');
    const operationId = `isr-extraction:${user.organizationId}:${id}:${requestKey}`;
    const prior = await this.db.auditLog.findFirst({
      where: { organization_id: user.organizationId, entidad: 'CalculoISR', entidad_id: id, accion: 'EXTRAER_DATOS_ISR_IA', detalles: { path: ['operation_id'], equals: operationId } },
    });
    if (prior) {
        return {
          provider: 'OpenAI',
          model: current.propuestas[0]?.model_version || getOpenAIModelName(),
          proposals: current.propuestas.length,
          conflicts: [...new Set(current.propuestas.filter((item) => item.status === 'CONFLICTO').map((item) => item.field_path))],
          idempotent: true,
        };
    }
    const readable: DocumentoParaExtraccion[] = [];
    for (const link of current.documentos) {
      let file: Buffer;
      try {
        assertDocumentarySourceScope(user.organizationId, link.documento.organization_id);
        file = await downloadFile(link.documento.storage_key);
        verifyDocumentaryBytes(file, { sha256: link.documento.checksum_sha256, sizeBytes: link.documento.size_bytes });
      } catch (error) {
        if (error instanceof DocumentarySourceError) throw new ISRValidationError(error.code, error.message);
        throw error;
      }
      readable.push({ buffer: file, mimeType: link.documento.mime_type, tipoDocumento: link.documento.tipo, documentoId: link.documento.id, nombreOriginal: link.documento.nombre_original });
    }
    if (!readable.length) throw new ISRValidationError('DOCUMENT_REQUIRED', 'Carga al menos un documento antes de extraer información.');
    const extraction = await extraerMultiplesDocumentos(readable, {
      actor: { userId: user.id, organizationId: user.organizationId, membershipId: user.membershipId,
        role: user.rol, permissions: user.permissions, scope: user.scope, sessionId: user.sessionId },
      idempotencyKey: operationId, traceId: operationId, purpose: 'ISR',
    });
    const fields = normalizeISRExtractionFields(extraction.campos).map(field => ({ ...field,
      valor: canonicalExtractedValue(field.campo, field.valor), fragmento: field.fragmento || field.valor }));
    if (fields.some((field) => !readable.some((source) => source.documentoId === field.documento_id))) throw new ISRValidationError('ISR_EXTRACTION_SOURCE_INVALID', 'La propuesta no identifica inequívocamente un documento del cálculo.', undefined, 409);
    const groups = new Map<string, typeof fields>();
    for (const field of fields) { const list = groups.get(field.campo) || []; list.push(field); groups.set(field.campo, list); }
    const conflicts = new Set<string>();
    for (const [field, values] of groups) if (new Set(values.map((value) => value.valor.trim().toUpperCase())).size > 1) conflicts.add(field);
    await this.db.$transaction(async (tx) => {
      await tx.calculoISRPropuesta.deleteMany({ where: { organization_id: user.organizationId, calculo_id: id, status: { in: ['PENDIENTE', 'CONFLICTO'] } } });
      for (const field of fields) {
        const doc = readable.find((item) => item.documentoId === field.documento_id)!;
        await tx.calculoISRPropuesta.create({ data: { organization_id: user.organizationId, calculo_id: id, field_path: field.campo, proposed_value: json(field.valor), status: conflicts.has(field.campo) ? 'CONFLICTO' : 'PENDIENTE', source_document_id: doc.documentoId, source_document_name: doc.nombreOriginal, source_page: field.pagina, confidence: field.confianza === 'LECTURA_CLARA' ? new Prisma.Decimal('0.95') : field.confianza === 'LECTURA_DUDOSA' ? new Prisma.Decimal('0.65') : new Prisma.Decimal('0.35'), model_version: extraction.modelo || getOpenAIModelName(), source_fragment: field.fragmento?.slice(0, 400), conflict_group: conflicts.has(field.campo) ? field.campo : null } });
      }
      await tx.auditLog.create({ data: { organization_id: user.organizationId, user_id: user.id, accion: 'EXTRAER_DATOS_ISR_IA', entidad: 'CalculoISR', entidad_id: id, detalles: json({ operation_id: operationId, documentos: readable.length, propuestas: fields.length, conflictos: conflicts.size, persistencia_input: false }) } });
    });
    return { provider: extraction.proveedor, model: extraction.modelo, proposals: fields.length, conflicts: [...conflicts], idempotent: false };
  }

  async interpretOperation(user: AuthUser, id: string, description: string, requestKey: string) {
    const current = await this.get(user, id);
    if (!user.permissions?.includes('isr.write') || !user.permissions?.includes('ia.execute')) throw new ISRValidationError('ISR_AI_DENIED', 'No tienes permiso para interpretar operaciones fiscales con IA.', undefined, 403);
    const text = String(description || '').trim(), key = String(requestKey || '').trim();
    if (!key || key.length > 140) throw new ISRValidationError('IDEMPOTENCY_REQUIRED', 'La interpretación requiere una clave de idempotencia válida.');
    if (text.length < 15 || text.length > 12_000) throw new ISRValidationError('ISR_DESCRIPTION_INVALID', 'Describe la operación entre 15 y 12.000 caracteres.');
    if (!isV3Input(current.input_data)) throw new ISRValidationError('ISR_PROPOSAL_V3_REQUIRED', 'Guarda este borrador en el editor v3 antes de interpretar la operación.', undefined, 409);
    const digest = crypto.createHash('sha256').update(text).digest('hex');
    const operationId = `isr-text:${crypto.createHash('sha256').update(`${user.organizationId}:${id}:${key}`).digest('hex')}`;
    const prior = await this.db.calculoISRDocumento.findFirst({ where: { organization_id: user.organizationId, calculo_id: id, idempotency_key: operationId }, include: { documento: true } });
    if (prior) {
      if ((prior.documento.datos_extraidos as Record<string, unknown> | null)?.description_sha256 !== digest) throw new ISRValidationError('ISR_KEY_REUSED', 'Esta solicitud ya corresponde a otra descripción.', undefined, 409);
      return { proposals: await this.db.calculoISRPropuesta.count({ where: { organization_id: user.organizationId, calculo_id: id, source_document_id: prior.documento_id } }), idempotent: true, source_document_id: prior.documento_id };
    }
    const facts = await interpretISROperationWithAI(user, text, operationId, this.gateway);
    if (!facts.length) throw new ISRValidationError('ISR_DESCRIPTION_NO_FACTS', 'No se detectaron hechos inequívocos. Puedes completar la captura manualmente.', undefined, 422);
    // Validate the closed mapping before publishing any proposals. Identity and
    // new-party destinations remain a separate explicit human choice.
    for (const fact of facts) if (!describeISRProposal(fact.field).requires_party) applyISRProposal(current.input_data, fact.field, fact.value);
    const source = await Packer.toBuffer(new Document({ sections: [{ children: [
      new Paragraph({ children: [new TextRun({ text: 'DESCRIPCIÓN DE OPERACIÓN — FUENTE DECLARADA POR EL USUARIO', bold: true })] }),
      new Paragraph('No es escritura, constancia oficial ni verificación jurídica. Las propuestas requieren confirmación y soporte documental.'),
      ...text.split('\n').map((line) => new Paragraph(line)),
    ] }] }));
    const storageKey = `organizations/${user.organizationId}/isr/${id}/descripciones/${crypto.randomUUID()}.docx`;
    await uploadFile(source, storageKey, 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    try {
      const result = await this.db.$transaction(async (tx) => {
        await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:isr001-calculate:${user.organizationId}:${id}`}))`);
        const stillAllowed = await tx.calculoISR.findFirst({ where: { id, organization_id: user.organizationId, archived_at: null, ...isrObjectWhere(user) }, select: { id: true } });
        if (!stillAllowed) throw new ISRValidationError('ISR_NOT_FOUND', 'El cálculo ya no está disponible dentro de tu alcance.', undefined, 404);
        const duplicate = await tx.calculoISRDocumento.findFirst({ where: { organization_id: user.organizationId, calculo_id: id, idempotency_key: operationId } });
        if (duplicate) return { idempotent: true, source_document_id: duplicate.documento_id, proposals: facts.length };
        const document = await tx.documento.create({ data: { organization_id: user.organizationId, nombre_original: 'Descripción de operación — declaración del usuario.docx', nombre_interno: storageKey, storage_key: storageKey, tipo: 'ISR_DESCRIPCION_OPERACION', categoria: 'SAT', mime_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', size_bytes: source.length, checksum_sha256: crypto.createHash('sha256').update(source).digest('hex'), subido_por_id: user.id,
          datos_extraidos: json({ source: 'USER_DECLARED_NOT_OFFICIAL', description_sha256: digest, blob_sha256: crypto.createHash('sha256').update(source).digest('hex'), operation_id: operationId }) } });
        await tx.calculoISRDocumento.create({ data: { organization_id: user.organizationId, calculo_id: id, documento_id: document.id, creado_por_id: user.id, idempotency_key: operationId } });
        const groups = new Map<string, Set<string>>();
        for (const fact of facts) { const values = groups.get(fact.field) || new Set<string>(); values.add(fact.value); groups.set(fact.field, values); }
        for (const fact of facts) await tx.calculoISRPropuesta.create({ data: { organization_id: user.organizationId, calculo_id: id, field_path: fact.field, proposed_value: fact.value, source_document_id: document.id, source_document_name: document.nombre_original, source_fragment: fact.excerpt,
          model_version: 'AI_GATEWAY:ISR_OPERATION_INTERPRETATION:v1', status: fact.field !== 'party' && groups.get(fact.field)!.size > 1 ? 'CONFLICTO' : 'PENDIENTE' } });
        await tx.auditLog.create({ data: { organization_id: user.organizationId, user_id: user.id, accion: 'INTERPRETAR_OPERACION_ISR_IA', entidad: 'CalculoISR', entidad_id: id, detalles: json({ source_document_id: document.id, operation_id: operationId, description_sha256: digest, proposals: facts.length, input_modified: false, tax_calculated: false }) } });
        return { idempotent: false, source_document_id: document.id, proposals: facts.length };
      }, { maxWait: 10_000, timeout: 20_000 });
      if (result.idempotent) await deleteFile(storageKey).catch(() => undefined);
      return result;
    } catch (error) { await deleteFile(storageKey).catch(() => undefined); throw error; }
  }

  async reviewProposal(user: AuthUser, id: string, proposalId: string, action: 'ACEPTADA' | 'RECHAZADA', options: { expectedUpdatedAt?: string; partyId?: string } = {}) {
    if (!user.permissions?.includes('isr.write')) throw new ISRValidationError('ISR_WRITE_FORBIDDEN', 'No tienes permiso para modificar el cálculo.', undefined, 403);
    await this.get(user, id);
    return this.db.$transaction(async (tx) => {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`pravia:isr001-calculate:${user.organizationId}:${id}`}))`);
      const current = await tx.calculoISR.findFirst({ where: { id, organization_id: user.organizationId, archived_at: null, ...isrObjectWhere(user) }, include: { documentos: { where: { estatus: 'ACTIVO' }, select: { documento_id: true } } } });
      if (!current) throw new ISRValidationError('ISR_NOT_FOUND', 'El cálculo no existe o no está dentro de tu alcance.', undefined, 404);
      const proposal = await tx.calculoISRPropuesta.findFirst({ where: { id: proposalId, organization_id: user.organizationId, calculo_id: id } });
      if (!proposal) throw new ISRValidationError('PROPOSAL_NOT_FOUND', 'La propuesta ya no está disponible.');
      if (proposal.status === action) return proposal;
      if (['ACEPTADA', 'RECHAZADA'].includes(proposal.status)) throw new ISRValidationError('ISR_PROPOSAL_ALREADY_REVIEWED', 'La propuesta ya fue revisada. Recarga el cálculo.', undefined, 409);
      let applied: ReturnType<typeof applyISRProposal> | undefined;
      if (action === 'ACEPTADA') {
        if (!options.expectedUpdatedAt || new Date(options.expectedUpdatedAt).getTime() !== current.updated_at.getTime()) throw new ISRValidationError('ISR_STALE_STATE', 'Recarga el cálculo antes de aplicar la propuesta.', undefined, 409);
        if (!current.documentos.some((link) => link.documento_id === proposal.source_document_id)) throw new ISRValidationError('ISR_PROPOSAL_SOURCE_INACTIVE', 'El documento de origen ya no está vinculado al cálculo.', undefined, 409);
        applied = applyISRProposal(current.input_data as unknown as ISRCalculationInput | ISRV3Input, proposal.field_path, proposal.proposed_value, { partyId: options.partyId });
        const next = applied.input as ISRCalculationInput;
        await tx.calculoISR.update({ where: { id }, data: {
          input_data: json(next), estado: statusFrom(next, false), datos_modificados: current.ultima_version > 0, actualizado_por_id: user.id,
          ...inputSummary(next),
        } });
      }
      const updated = await tx.calculoISRPropuesta.update({ where: { id: proposalId }, data: { status: action, reviewed_by_id: user.id, reviewed_at: new Date() } });
      await tx.auditLog.create({ data: { organization_id: user.organizationId, user_id: user.id, accion: action === 'ACEPTADA' ? 'ACEPTAR_PROPUESTA_ISR_IA' : 'RECHAZAR_PROPUESTA_ISR_IA', entidad: 'CalculoISR', entidad_id: id,
        valores_anteriores: applied ? json({ path: applied.path, value: applied.previous }) : undefined,
        valores_nuevos: applied ? json({ path: applied.path, value: applied.value }) : undefined,
        detalles: json({ propuesta_id: proposalId, campo: proposal.field_path, applied_path: applied?.path || null, source_document_id: proposal.source_document_id, source_page: proposal.source_page, master_modified: false, calculated_versions_modified: false }) } });
      return updated;
    }, { maxWait: 10_000, timeout: 20_000 });
  }
}

export const isrService = new ISRService();

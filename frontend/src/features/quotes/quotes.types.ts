export const QUOTE_STATES = ['BORRADOR', 'ENVIADA_NOTARIA', 'PRESUPUESTO_RECIBIDO', 'EN_REVISION_ABOGADO', 'ENVIADA_CLIENTE', 'EN_NEGOCIACION', 'ACEPTADA', 'RECHAZADA', 'VENCIDA', 'SUSPENDIDA', 'CANCELADA', 'CONVERTIDA_EXPEDIENTE'] as const;
export type QuoteState = typeof QUOTE_STATES[number];

export const QUOTE_CONTRACT_STAGES = ['BORRADOR', 'EN_ELABORACION', 'ENVIADA_CLIENTE', 'EN_SEGUIMIENTO', 'ACEPTADA', 'RECHAZADA', 'ACEPTO_ANTICIPO', 'SUSPENDIDA', 'CANCELADA', 'CONVERTIDA_EXPEDIENTE'] as const;
export type QuoteContractStage = typeof QUOTE_CONTRACT_STAGES[number];
export type QuoteContractAction = 'COMENZAR_ELABORACION' | 'ENVIAR_CLIENTE' | 'INICIAR_SEGUIMIENTO' | 'REENVIAR_CLIENTE' | 'ACEPTAR' | 'RECHAZAR' | 'SUSPENDER' | 'CANCELAR' | 'CONVERTIR' | 'REGISTRAR_ACEPTACION_ANTICIPO';
export type QuoteWorkflowEvent = {
  id: string; previous: QuoteContractStage | null; next: QuoteContractStage;
  previousLabel?: string | null; nextLabel: string; action: string; actionLabel: string;
  effectiveAt: string; recordedAt: string; channel?: string | null; recipient?: string | null;
  reason?: string | null; changesStage: boolean; actor: string;
  quoteVersion?: { id: string; version: number; pdf_url?: string | null } | null;
};
export type QuoteWorkflow = {
  stage: QuoteContractStage | null; stageLabel: string; stageEnteredAt?: string | null;
  knowledge: 'KNOWN' | 'UNKNOWN_LEGACY' | 'NOT_APPLICABLE'; version: number;
  stages?: Array<{ code: QuoteContractStage; label: string }>;
  actions: Array<QuoteContractAction | { code: QuoteContractAction; label: string }>;
  firstSentAt?: string | null; lastSentAt?: string | null; acceptedAdvanceAt?: string | null;
  daysWithoutResponse?: number | null;
  suspendedAt?: string | null; cancelledAt?: string | null; convertedAt?: string | null;
  provenance?: string | null; events?: QuoteWorkflowEvent[];
};

export type QuoteConceptCategory = 'HONORARIOS' | 'IVA_HONORARIOS' | 'IMPUESTOS_DERECHOS' | 'OTRO_GASTO' | 'OTROS';
export type QuoteConcept = { categoria: QuoteConceptCategory; concepto: string; monto: number };
export type QuoteBudgetConcept = { id?: string; categoria: QuoteConceptCategory; concepto: string; importe: number | string; orden: number;
  origen?: 'MANUAL' | 'IMPORTADO' | 'IA_PROPUESTA' | 'DERIVADO';
  tratamiento_iva?: 'SIN_IMPUESTO' | 'GRAVADO' | 'EXENTO' | 'NO_OBJETO' | 'REQUIERE_REVISION' | null;
  iva_tasa?: string | null; regla_fiscal_fuente?: string | null; regla_fiscal_version?: string | null };
export type QuoteBudget = {
  concepts: QuoteBudgetConcept[];
  totals: { honorarios: string; iva_honorarios: string; subtotal_honorarios: string; impuestos_derechos: string;
    otros_gastos?: string; iva_otros_gastos?: string; subtotal_otros_gastos?: string; requires_review?: boolean; total: string };
};

export type QuoteVersion = {
  id: string;
  version: number;
  desglose_notaria?: unknown;
  desglose_pravia?: unknown;
  total_notaria: number | string;
  honorarios_pravia: number | string;
  total_cliente: number | string;
  notas?: string | null;
  pdf_url?: string | null;
  aprobada: boolean;
  created_at: string;
  conceptos?: Array<{ id: string; concepto: string; categoria: QuoteConceptCategory; importe: number | string; orden: number; origen: 'MANUAL' | 'IMPORTADO' }>;
};

export type QuoteFollowUp = {
  id: string;
  tipo: string;
  destinatario: string;
  resumen: string;
  resultado?: string | null;
  proxima_accion?: string | null;
  responsable?: string | null;
  fecha_proximo_seguimiento?: string | null;
  created_at: string;
  usuario?: { nombre?: string | null; apellido?: string | null } | null;
};

export type QuoteDocument = {
  id: string;
  nombre_original: string;
  mime_type?: string | null;
  tipo?: string | null;
  fecha_carga?: string | null;
  origen_etiqueta?: string;
  can_delete?: boolean;
  datos_extraidos?: { generation?: { pdf_status?: 'PENDING' | 'ERROR' | 'READY'; pdf_document_id?: string; pdf_error_code?: string; source_document_id?: string } } | null;
};

export type ConversionEligibility = {
  eligible: boolean;
  accepted: boolean;
  approvedVersion: boolean;
  validatedAdvance: boolean;
  validatedAdvanceTotal: number;
  notConverted: boolean;
  linkedProspect: boolean;
  failures: string[];
};

export type Quote = {
  valor_operacion?: string | number | null;
  valor_catastral?: string | number | null;
  valor_avaluo?: string | number | null;
  predio_principal_id?: string | null;
  cuenta_predial?: string | null;
  importe_predial?: string | number | null;
  fuente_notarial_id?: string | null;
  fuente_notarial?: { received_at: string; version: number; documento: { id: string; nombre_original: string; mime_type?: string } } | null;
  id: string;
  numero_solicitud?: string | null;
  numero_cotizacion?: string | null;
  version_actual: number;
  prospecto_id?: string | null;
  user_id: string;
  collaborators?: Array<{ user_id: string; assigned_at?: string }>;
  notaria_id?: string | null;
  estado: QuoteState;
  fecha_solicitud_notaria?: string | null;
  fecha_limite_respuesta_notaria?: string | null;
  fecha_presupuesto_recibido?: string | null;
  fecha_enviada_cliente?: string | null;
  fecha_aceptacion_cliente?: string | null;
  fecha_aprobacion_version?: string | null;
  fecha_conversion_expediente?: string | null;
  total_notaria?: number | string | null;
  honorarios_pravia?: number | string | null;
  total_cliente?: number | string | null;
  cuerpo_correo_notaria?: string | null;
  cuerpo_correo_cliente?: string | null;
  created_at: string;
  updated_at: string;
  prospecto?: { id?: string; nombre: string; tipo_acto?: string | null; email?: string | null; telefono?: string | null } | null;
  notaria?: { id?: string; nombre: string; correo_general?: string | null; correo_proyectos?: string | null } | null;
  creada_por?: { id?: string; nombre: string; apellido?: string | null } | null;
  versiones: QuoteVersion[];
  seguimientos?: QuoteFollowUp[];
  documentos?: QuoteDocument[];
  pagos?: Array<{ id: string; monto: number | string; estatus: string; categoria_ingreso: string }>;
  expediente?: { id: string; numero_pravia?: string | null } | null;
  transiciones_permitidas?: QuoteState[];
  conversion?: ConversionEligibility;
  workflow?: QuoteWorkflow;
  presupuesto?: QuoteBudget;
  propuestasIA?: QuoteAIProposal[];
  contexto_operacion?: string | null;
  territorio_operacion?: { jurisdiction: string; state: string; municipality: string | null; confirmedById: string; confirmedAt: string } | null;
  correo_cc?: string | null;
  correo_asunto?: string | null;
  actos?: Array<{ id: string; tipo_acto_id: string; orden: number; confirmed_at?: string | null; tipo_acto: { id: string; nombre: string; codigo_catalogo?: string | null } }>;
  solicitante_formal?: { id: string; nombre_busqueda: string; tipo_persona: 'FISICA' | 'MORAL'; estatus?: string; archived_at?: string | null } | null;
  cliente_provisional_nombre?: string | null;
  valores_simulacion_predio?: { valor_operacion?: string; valor_catastral?: string; valor_avaluo?: string } | null;
};

export type QuoteAIProposal = {
  id: string; status: 'PENDIENTE' | 'APLICADA' | 'DESCARTADA' | 'SUPERADA'; created_at: string;
  model_version: string;
  proposal: { concepts: Array<{ categoria: QuoteConceptCategory; concepto: string; importe: number; explanation?: { layer: string; sample_size?: number; range?: { min: number; median: number; max: number }; reason: string } }>; totals: { total: string | number } };
  evidence_packet: { layers?: { tariff?: Array<{ code: string; title: string; official_url?: string | null }>; internal_policy?: Array<{ code: string; title: string; label: string }>; validated_comparables?: { sample_quotes: number; act: string }; legal_library?: { evidence: Array<{ source_id: string; title: string; label: string; version: number; article_heading?: string | null; article_fragment: string; official_url?: string | null; jurisdiction: string }>; official_directories?: Array<{ title: string; url: string }> } }; legal_review?: Array<{ category: string; status: string; message: string; amount?: string; article?: string; official_url?: string; uma_url?: string }>; taxes_notice?: string };
};

export type QuoteMetrics = { sent: number; accepted: number; totalAmount: number; conversionRate: number | null };
export type QuoteListMeta = {
  page: number; pageSize: number; total: number; totalPages: number; hasNextPage: boolean; hasPreviousPage: boolean;
  countsByState: Partial<Record<QuoteState, number>>;
  metrics: QuoteMetrics;
};
export type QuoteAnalyticsMonth = { key: string; label: string; sentAmount: number; acceptedAmount: number; sentCount: number; acceptedCount: number; rate: number };
export type QuoteListResult = {
  data: Quote[];
  meta: QuoteListMeta;
  facets: { acts: string[]; responsibles: Array<{ id: string; name: string }> };
  analytics: QuoteAnalyticsMonth[];
};
export type QuoteListFilters = { search?: string; state?: QuoteState | ''; act?: string; responsible?: string; dateFrom?: string; dateTo?: string; period?: '6m' | 'year'; page?: number; pageSize?: number };

export type ProspectCandidate = { id: string; nombre: string; tipo_acto?: string | null; email?: string | null; telefono?: string | null; cotizacion?: { id: string } | null };
export type NotaryOption = { id: string; nombre: string; numero_notaria?: string | null; entidad_federativa?: string | null; municipio?: string | null; correo_general?: string | null; correo_proyectos?: string | null; activa: boolean };
export type QuoteActTypeOption = {
  id: string; nombre: string; codigo?: string | null;
  tipoActoCaracteresCompareciente?: Array<{ caracter_id: string; caracter: { nombre: string } }>;
};

export type CreateQuoteVersionInput = {
  desglose_notaria: { rubros: QuoteConcept[] };
  desglose_pravia: { participacion_pravia: number };
  total_notaria: number;
  honorarios_pravia: number;
  notas?: string;
  aprobada?: boolean;
  conceptos?: Array<{ categoria: QuoteConceptCategory; concepto: string; importe: number }>;
  origen?: 'MANUAL' | 'IMPORTADO';
};

export type QuoteBudgetExtraction = {
  rubros: Array<{ id: string; concepto: string; nombre_original?: string; monto: number; categoria: string }>;
  total_notaria: number;
  total_pdf_declarado: number;
  suma_valida: boolean;
  mensaje_validacion: string;
  diferencia_monto: number;
  error?: string;
};

import catalog from './satCfdiCatalog_20261029.json';

// Snapshot versionado del XLS oficial de CFDI 4.0. Cargar el módulo es
// idempotente y no modifica catálogos ni datos de ningún tenant.
export const SAT_FISCAL_REGIME_SOURCE = `${catalog.fuente.archivo}:${catalog.fuente.sha256}`;
export const SAT_CFDI_CATALOG_SOURCE = catalog.fuente;
export const SAT_FISCAL_REGIMES = catalog.regimenFiscal.items.map((item) => ({
  ...item,
  tipo: item.tiposPersona.length === 2 ? 'AMBAS' : item.tiposPersona[0],
}));
export const SAT_CFDI_USES = catalog.usoCFDI.items;

export type SatPersonType = 'FISICA' | 'MORAL';

export const normalizeRegimeLabel = (value: string) => value.trim().normalize('NFD')
  .replace(/[\u0300-\u036f]/g, '').replace(/^regimen\s+(?:de\s+)?/i, '')
  .replace(/[^a-z0-9]+/gi, ' ').trim().toLowerCase();

function activeOn(item: { vigenteDesde: string; vigenteHasta: string | null }, date: string) {
  return item.vigenteDesde <= date && (!item.vigenteHasta || date <= item.vigenteHasta);
}

export function satRegime(code: string, date = new Date().toISOString().slice(0, 10)) {
  return SAT_FISCAL_REGIMES.find((item) => item.clave === code && activeOn(item, date)) || null;
}

export function satCfdiUse(code: string, date = new Date().toISOString().slice(0, 10)) {
  return SAT_CFDI_USES.find((item) => item.clave === code && activeOn(item, date)) || null;
}

export function satCfdiUseCompatible(code: string, regime: string, personType: SatPersonType,
  date = new Date().toISOString().slice(0, 10)) {
  const use = satCfdiUse(code, date);
  const receiverRegime = satRegime(regime, date);
  return Boolean(use && receiverRegime && use.tiposPersona.includes(personType) &&
    receiverRegime.tiposPersona.includes(personType) && use.regimenesReceptor.includes(regime));
}

export const satMexicoDate = (now = new Date()) => {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Mexico_City', year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(now);
  return ['year', 'month', 'day'].map(type => parts.find(part => part.type === type)?.value).join('-');
};

export const satPersonTypeFromRfc = (rfc: string | null | undefined): SatPersonType | null => {
  if (!rfc || /^(?:XAXX010101000|XEXX010101000)$/i.test(rfc) || !/^[A-Z&Ñ]{3,4}\d{6}[A-Z0-9]{3}$/i.test(rfc)) return null;
  return rfc.length === 12 ? 'MORAL' : 'FISICA';
};

function civilDate(input: string | null | undefined) {
  if (!input) return null;
  const trimmed = input.trim();
  const iso = /^\d{2}\/\d{2}\/\d{4}$/.test(trimmed) ? trimmed.split('/').reverse().join('-') : trimmed;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null;
  const parsed = new Date(`${iso}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === iso ? iso : null;
}

export function resolveLiteralSatRegime(input: { literal: string; personType: SatPersonType | null; date?: string; starts?: string | null; ends?: string | null }, items = SAT_FISCAL_REGIMES) {
  const date = civilDate(input.date ?? satMexicoDate());
  const start = civilDate(input.starts);
  const end = civilDate(input.ends);
  const normalized = normalizeRegimeLabel(input.literal);
  const named = normalized ? items.filter(item => normalizeRegimeLabel(item.descripcion) === normalized) : [];
  const eligible = date ? named.filter(item => activeOn(item, date) && !!input.personType && item.tiposPersona.includes(input.personType)) : [];
  const status = !date || (input.starts && !start) || (input.ends && !end) || (start && end && start > end) ? 'FECHA_NO_VERIFICABLE'
    : !named.length ? 'SIN_CORRESPONDENCIA'
      : !input.personType ? 'TIPO_PERSONA_PENDIENTE'
        : (start && date < start) || (end && date > end) || !named.some(item => activeOn(item, date)) ? 'NO_VIGENTE'
          : !eligible.length ? 'TIPO_PERSONA_INCOMPATIBLE'
            : eligible.length > 1 ? 'AMBIGUO' : 'PROPUESTO';
  return { status, match: status === 'PROPUESTO' ? eligible[0] : null,
    candidates: status === 'PROPUESTO' || status === 'AMBIGUO' ? eligible : [], date, catalogSource: SAT_FISCAL_REGIME_SOURCE };
}

export function mapLiteralSatRegime(literal: string) {
  const normalized = normalizeRegimeLabel(literal);
  const matches = SAT_FISCAL_REGIMES.filter(item => activeOn(item, satMexicoDate()) && normalizeRegimeLabel(item.descripcion) === normalized);
  return matches.length === 1 ? matches[0] : null;
}

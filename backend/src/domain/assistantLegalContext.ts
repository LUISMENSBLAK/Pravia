const relevance = /\b(?:biblioteca|fundamento|fundamenta|articulo|codigo|ley|leyes|jurisprudencia|normativ[ao]|arancel|criterio|impuestos?|derechos? registrales?|isabi|vulnerable|beneficiario controlador|aviso (?:preventivo|cautelar|uif)|honorarios notariales|cumplimiento)\b/i;
const legalActions = /^(?:project\.|compliance\.|isr\.|quote\.(?:generate|propose|apply))/;
const jurisdictionNames = /\b(NAYARIT|JALISCO|MICHOACAN|COLIMA|FEDERAL)\b/i;

export function assistantLegalContext(message: string, action?: string) {
  const normalized = message.normalize('NFD').replace(/\p{M}/gu, '');
  if (!relevance.test(normalized) && !legalActions.test(action || '')) return null;
  const jurisdiction = jurisdictionNames.exec(normalized)?.[1]?.toUpperCase();
  return { query: message.trim().slice(0, 500), ...(jurisdiction ? { jurisdiction } : {}) };
}

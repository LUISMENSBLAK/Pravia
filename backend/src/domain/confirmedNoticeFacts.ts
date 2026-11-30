import { hasValidIdentifierStructure, normalizeIdentifier } from './mexicanIdentity';

export const confirmedNoticePrefix = 'comparecientes_confirmados.';
export const confirmedNoticeFields = ['rfc', 'curp', 'razon_social'] as const;
type ConfirmedField = (typeof confirmedNoticeFields)[number];
type CanonicalParty = { id: string; role: string; actId: string | null; fields: Partial<Record<ConfirmedField, string | null>> };
type FieldSource = { id: string; compareciente_id: string; campo: string; estado: string; valor_confirmado: string | null; valor_detectado: string | null;
  documento_id: string | null; checksum: string | null; pagina: number | null; confirmado_por_id: string | null; confirmado_at: Date | null; created_at: Date };
export type ConfirmedNoticeFact = { value: string; partyId: string; documentId: string; page: number | null; checksum: string; decisionId: string; confirmedAt: string };

const normalize = (field: ConfirmedField, value: string | null | undefined) => {
  const trimmed = value?.trim().normalize('NFC') || '';
  return field === 'razon_social' ? trimmed.replace(/\s+/g, ' ').toLocaleUpperCase('es-MX') : normalizeIdentifier(trimmed);
};

export function confirmedNoticeFacts(parties: CanonicalParty[], sources: FieldSource[], scope: { kind: string; key: string }) {
  const result: Record<string, Record<string, ConfirmedNoticeFact>> = Object.create(null);
  if (!['EXPEDIENTE', 'ACT_SET', 'SUBJECT'].includes(scope.kind) || !scope.key.startsWith(`${scope.kind}:`)) return result;
  const scopeValues = new Set(scope.key.slice(scope.kind.length + 1).split(','));
  const byRole = new Map<string, Map<string, CanonicalParty>>();
  for (const party of parties) {
    if (!/^[a-zA-Z0-9_-]{1,100}$/.test(party.role)) continue;
    if (scope.kind === 'ACT_SET' && (!party.actId || !scopeValues.has(party.actId))) continue;
    if (scope.kind === 'SUBJECT' && !scopeValues.has(party.id)) continue;
    if (!byRole.has(party.role)) byRole.set(party.role, new Map());
    byRole.get(party.role)!.set(party.id, party);
  }
  for (const [role, matches] of byRole) {
    if (matches.size !== 1) continue; // Never resolve a role by array position or by arbitrary sort order.
    const party = Array.from(matches.values())[0];
    const facts: Record<string, ConfirmedNoticeFact> = Object.create(null);
    for (const field of confirmedNoticeFields) {
      const current = normalize(field, party.fields[field]);
      if (!current || !hasValidIdentifierStructure(field, current)) continue;
      const candidates = sources.filter(row => row.compareciente_id === party.id && row.campo === field);
      const decisions = candidates.filter(row => row.confirmado_at && row.confirmado_por_id && ['CONFIRMADO', 'EDITADO_MANUALMENTE'].includes(row.estado))
        .sort((a, b) => b.confirmado_at!.getTime() - a.confirmado_at!.getTime() || a.id.localeCompare(b.id));
      const latestTime = decisions[0]?.confirmado_at?.getTime();
      const latest = decisions.filter(row => row.confirmado_at?.getTime() === latestTime);
      if (latest.some(row => normalize(field, row.valor_confirmado) !== current)) continue;
      const latestDecision = latest.find(row => row.estado === 'CONFIRMADO' && row.documento_id && row.checksum);
      if (!latestDecision || latestDecision.estado !== 'CONFIRMADO' || normalize(field, latestDecision.valor_confirmado) !== current
        || !latestDecision.documento_id || !latestDecision.checksum || !/^[a-f0-9]{64}$/i.test(latestDecision.checksum)) continue;
      if (candidates.some(row => ['EN_CONFLICTO', 'PENDIENTE_CONFIRMACION'].includes(row.estado) && row.created_at >= latestDecision.confirmado_at!
        && (row.estado === 'EN_CONFLICTO' || Boolean(row.valor_detectado && normalize(field, row.valor_detectado) !== current)))) continue;
      facts[field] = { value: field === 'razon_social' ? party.fields[field]!.trim() : current, partyId: party.id, documentId: latestDecision.documento_id, page: latestDecision.pagina,
        checksum: latestDecision.checksum, decisionId: latestDecision.id, confirmedAt: latestDecision.confirmado_at!.toISOString() };
    }
    if (Object.keys(facts).length) result[role] = facts;
  }
  return result;
}

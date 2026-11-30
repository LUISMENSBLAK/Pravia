import { createHash } from 'node:crypto';
import { hasValidIdentifierStructure } from './mexicanIdentity';

export type IneCurpBinding = { digest: string; page: number; ambiguousPair: '0O' | '1I' };
export type IneCurpSupport = { document_id: string; sha256: string; curp: string };
export function ineCurpDigest(curp: string, documentSha: string) {
  // The uncertain character (position 17) is deliberately not used to link
  // people. Every other position, including the last digit, must agree.
  return createHash('sha256').update(`pravia:ine-curp:v1:${documentSha}:${curp.slice(0, 16)}|${curp[17]}`).digest('hex');
}

type Field = { campo: string; valor: string; confianza: string; documento_id?: string; fuente?: string };
export function cotejarIneCurp<T extends Field>(fields: T[], bundle: {
  ine?: Array<{ document_id: string; sha256: string; curp_binding?: IneCurpBinding; warnings: string[] }>;
  supporting?: IneCurpSupport[];
  confirmedCurp?: string | null;
}) {
  const ambiguous = (bundle.ine || []).filter(doc => doc.warnings.includes('CURP_CARACTER_AMBIGUO') || doc.warnings.includes('CURP_CONTRADICTORIA'));
  if (!ambiguous.length) return { fields, warnings: [] };
  const ignoredCurps = fields.filter(f => f.campo !== 'curp');
  const bindable = ambiguous.filter(doc => doc.curp_binding && /^[a-f0-9]{64}$/.test(doc.sha256));
  if (bindable.length !== ambiguous.length) return { fields: ignoredCurps, warnings: ['CURP pendiente: el original no ofrece un patrón unívoco para cotejo. Los demás campos siguen disponibles.'] };
  const confirmed = bundle.confirmedCurp?.trim().toUpperCase();
  const canonical = (value: string) => value.trim().toUpperCase();
  const independent = new Map((bundle.supporting || []).map(doc => [doc.document_id, doc]));
  const withEvidence = fields.filter(field => {
    if (field.campo !== 'curp' || field.confianza !== 'LECTURA_CLARA') return false;
    const source = independent.get(field.documento_id || '');
    return Boolean(source && canonical(source.curp) === canonical(field.valor) && /^[a-f0-9]{64}$/.test(source.sha256) && bindable.every(ine => ine.sha256 !== source.sha256 && ine.document_id !== source.document_id) &&
      hasValidIdentifierStructure('curp', canonical(field.valor)));
  });
  const agrees = (value: string) => bindable.every(ine => ine.curp_binding!.ambiguousPair.includes(value[16]) && ineCurpDigest(value, ine.sha256) === ine.curp_binding!.digest);
  const matching = withEvidence.filter(field => agrees(canonical(field.valor)));
  const values = [...new Set(matching.map(field => canonical(field.valor)))];
  if (confirmed && hasValidIdentifierStructure('curp', confirmed) && (values.some(value => value !== confirmed)
      || !agrees(confirmed))) {
    return { fields: ignoredCurps, warnings: ['La CURP confirmada de la ficha no coincide con la evidencia de este lote. Se conserva la CURP de la ficha; revisa los originales.'] };
  }
  if (values.length !== 1 || withEvidence.some(field => canonical(field.valor) !== values[0])) {
    return { fields: ignoredCurps, warnings: [withEvidence.length ? 'CURP pendiente: las fuentes independientes discrepan o no acreditan el mismo identificador que la INE.' :
      'CURP pendiente: coteja el carácter dudoso con una constancia CURP o CSF legible de la misma persona. No se asignó automáticamente.'] };
  }
  const locations = [...new Set(bindable.map(ine => ine.curp_binding!.page))].sort((a, b) => a - b);
  return { fields: [...ignoredCurps, ...matching], warnings: [
    `La constancia CURP o CSF concuerda con los caracteres no ambiguos de la INE (página(s) ${locations.join(', ')}). Confirma el valor contra el documento fuente. Este cotejo no es una consulta a RENAPO.`,
  ] };
}

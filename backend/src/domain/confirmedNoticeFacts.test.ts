import { describe, expect, it } from 'vitest';
import { confirmedNoticeFacts } from './confirmedNoticeFacts';

const person = { id: 'party', role: 'CEDENTE', actId: 'act-A', fields: { rfc: 'QAS201015QA1', razon_social: 'QA SINTÉTICA' } };
const evidence = { id: 'confirmation', compareciente_id: 'party', campo: 'rfc', estado: 'CONFIRMADO', valor_confirmado: 'QAS201015QA1', valor_detectado: 'QAS201015QA1',
  documento_id: 'csf', checksum: 'a'.repeat(64), pagina: 2, confirmado_por_id: 'operator', confirmado_at: new Date('2026-11-25T11:00:00Z'), created_at: new Date('2026-11-25T10:00:00Z') };
const scope = { kind: 'ACT_SET', key: 'ACT_SET:act-A' };

describe('Reutilización documental confirmada en Avisos', () => {
  it('utiliza el valor de la ficha si coincide con la revisión documental humana y conserva su procedencia', () => {
    expect(confirmedNoticeFacts([person], [evidence], scope)).toEqual({ CEDENTE: { rfc: { value: person.fields.rfc, partyId: person.id, documentId: 'csf', page: 2, checksum: evidence.checksum, decisionId: 'confirmation', confirmedAt: '2026-11-25T11:00:00.000Z' } } });
  });
  it('no rellena a partir de un rol ambiguo o un participante de un acto distinto', () => {
    expect(confirmedNoticeFacts([person, { ...person, id: 'another' }], [evidence], scope)).toEqual({});
    expect(confirmedNoticeFacts([{ ...person, actId: 'act-B' }], [evidence], scope)).toEqual({});
    expect(confirmedNoticeFacts([person, { ...person, id: 'another', actId: 'act-B' }], [evidence], scope).CEDENTE.rfc.value).toBe(person.fields.rfc);
  });
  it('no reutiliza un campo del maestro modificado, una fuente sin huella o una decisión sólo manual', () => {
    expect(confirmedNoticeFacts([{ ...person, fields: { rfc: 'ZZZ201015QA1' } }], [evidence], scope)).toEqual({});
    for (const change of [{ checksum: null }, { estado: 'EDITADO_MANUALMENTE' }, { confirmado_por_id: null }]) {
      expect(confirmedNoticeFacts([person], [{ ...evidence, ...change }], scope)).toEqual({});
    }
  });
  it('una nueva fuente discrepante bloquea el valor sin borrar la confirmación histórica', () => {
    const conflict = { ...evidence, id: 'newer', estado: 'PENDIENTE_CONFIRMACION', valor_detectado: 'ZZZ201015QA1', created_at: new Date('2026-11-26T11:00:00Z') };
    expect(confirmedNoticeFacts([person], [evidence, conflict], scope)).toEqual({});
    expect(confirmedNoticeFacts([person], [evidence], scope).CEDENTE.rfc.value).toBe(person.fields.rfc);
  });
});

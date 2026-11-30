import { describe, expect, it } from 'vitest';
import { normalizeNoticeStructuredField } from './noticeStructuredFields';

describe('captura estructurada de ficha H6', () => {
  it('preserva sociedades repetidas y un domicilio sin convertir ceros o códigos a números', () => {
    const societies = [{ rfc: 'QAZ230507AB1' }, { razon_social: 'SOCIEDAD SINTÉTICA' }];
    expect(normalizeNoticeStructuredField('DECLARANOT_26_ESCISION', 'sociedades', 'array', JSON.stringify(societies))).toEqual(societies);
    const address = { numero_exterior: '01', numero_interior: '', codigo_postal: '01000', colonia_sat: '00017' };
    expect(normalizeNoticeStructuredField('DECLARANOT_26_INSCRIPCION', 'domicilio', 'object', address)).toEqual(address);
  });

  it('conserva accionistas, capital y precisión decimal en la variante que los admite', () => {
    const company = { accionistas: [{ nombre: 'QA', numero_acciones: '0.10' }], capital_social: { capital_fijo: '1.00', capital_variable: '0.00' } };
    expect(normalizeNoticeStructuredField('PLD_FEP_CONSTITUCION', 'constitucion', 'object', company)).toEqual(company);
  });

  it.each(['["valor"]', '{"rfc":"QA"}', '[{"__proto__":{"x":1}}]', '[{"numero":"a\\nb"}]',
    JSON.stringify(Array.from({ length: 101 }, () => ({ rfc: 'QA' }))), JSON.stringify([{ razon_social: 'x'.repeat(2049) }])])('rechaza una sección inválida', input => {
    expect(() => normalizeNoticeStructuredField('DECLARANOT_26_FUSION', 'sociedades', 'array', input)).toThrow(expect.objectContaining({ code: 'H6_FICHE_FIELD_TYPE_INVALID' }));
  });

  it('rechaza secciones no previstas por la variante', () => {
    expect(() => normalizeNoticeStructuredField('DECLARANOT_26_LIQUIDACION', 'sociedades', 'array', []))
      .toThrow(expect.objectContaining({ code: 'H6_FICHE_STRUCTURED_FIELD_UNSUPPORTED' }));
  });
});

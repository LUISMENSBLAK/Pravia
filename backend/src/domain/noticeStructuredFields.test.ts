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

  it('habilita la captura de operaciones del 28 con representantes y liquidaciones anidados', () => {
    const rows = [{ adquirentes: [{ representantes: [{ rfc: 'RFC-QA' }] }], inmuebles: [{ liquidaciones: [{ monto_mxn: '1000.00' }] }] }];
    expect(normalizeNoticeStructuredField('DECLARANOT_28_ACTIVIDAD_VULNERABLE', 'operaciones', 'array', rows)).toEqual(rows);
    expect(() => normalizeNoticeStructuredField('DECLARANOT_28_ACTIVIDAD_VULNERABLE', 'operaciones', 'array', [{ adquirentes: [{ representantes: [{ rfc: { anidado: 'NO' } }] }] }])).toThrow();
  });

  it.each([
    ['PLD_FEP_MODIFICACION_PATRIMONIAL', 'modificacion_patrimonial'], ['PLD_FEP_FUSION', 'fusion'], ['PLD_FEP_ESCISION', 'escision'],
    ['PLD_FEP_COMPRAVENTA_ACCIONES', 'compra_venta_acciones'], ['PLD_FEP_FIDEICOMISO', 'constitucion_modificacion_fideicomiso'],
    ['PLD_FEP_CESION_DERECHOS', 'cesion_derechos_fideicomitente_fideicomisario'], ['PLD_FEP_MUTUO_CREDITO', 'contrato_mutuo_credito'], ['PLD_FEP_AVALUO', 'avaluo'],
  ])('admite la trama de %s y rechaza usar el objeto de una modalidad ajena', (layout, key) => {
    const block = { partes: [{ referencia: 'QA' }] };
    expect(normalizeNoticeStructuredField(layout, key, 'object', block)).toEqual(block);
    expect(normalizeNoticeStructuredField(layout, 'solicitantes', 'array', [{ rfc: 'RFC-QA' }])).toEqual([{ rfc: 'RFC-QA' }]);
    expect(() => normalizeNoticeStructuredField(layout, 'solo_otro', 'object', block)).toThrow();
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

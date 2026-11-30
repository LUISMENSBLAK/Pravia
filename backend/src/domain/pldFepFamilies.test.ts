import { createHash } from 'node:crypto';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { DOMParser } from '@xmldom/xmldom';
import { describe, expect, it } from 'vitest';
import { generatePldFepFamily, PLD_FEP_ADDITIONAL, validatePldFepXml, type PldFepFamily } from './pldFepPoder';

const now = new Date('2026-11-30T18:00:00Z');
const familyCatalogs = {
  tipo_alerta: ['100', '9999'], clave_otra_alerta: '9999', pais_nacionalidad: ['MX'], actividad_economica: ['1111100'], giro_mercantil: ['5313110'],
  tipo_fusion: ['1'], tipo_operacion_acciones: ['1'], forma_pago_acciones: ['1', '2'], instrumento_monetario: ['1'], moneda: ['1'],
  tipo_movimiento: ['1', '4', '6'], tipo_fideicomiso: ['1', '4'], tipo_inmueble: ['1'], codigo_postal: ['63730'], tipo_movimiento_participante: ['1'],
  tipo_cesion: ['1'], tipo_otorgamiento: ['1', '2'], tipo_garantia: ['2', '3', '99'], tipo_bien: ['1', '99'],
};
const person = { tipo_persona: 'FISICA', nombre: 'PERSONA QA', apellido_paterno: 'PRUEBA', apellido_materno: 'SINTETICA',
  fecha_nacimiento: '1980-10-10', pais_nacionalidad: 'MX', actividad_economica: '1111100' };
const corp = { tipo_persona: 'MORAL', denominacion_razon: 'SOCIEDAD QA', fecha_constitucion: '2000-03-05', rfc: 'QAZ000305QA1',
  pais_nacionalidad: 'MX', giro_mercantil: '5313110', capital_social_fijo: '50.00', folio_mercantil: 'QA-01' };
const richCorp = { ...corp, cotiza_en_bolsa: false, numero_total_acciones: '2.00', accionistas: [{ ...person, numero_acciones: '2.00' }] };
const beneficiary = { ...person, tipo_movimiento_fideicomisario: '1' };
const money = { moneda: '1', monto_operacion: '50.00' };
const context = { mes_reportado: '202611', clave_sujeto_obligado: 'QAXA851212QL1', referencia_aviso: 'QA01',
  prioridad: '1', tipo_alerta: '100', instrumento_publico: 'QA-1', fecha_operacion: '2026-11-15', solicitantes: [person] };
const cases = {
  FUSION: { tag: 'fusion', value: { tipo_fusion: '1', fusionadas: [corp], fusionante_determinadas: 'SI', fusionante: richCorp } },
  ESCISION: { tag: 'escision', value: { escindente: { ...richCorp, escindente_subsiste: 'SI' }, escindidas_determinadas: 'SI', escindidas: [richCorp] } },
  COMPRAVENTA_ACCIONES: { tag: 'compra_venta_acciones', value: { tipo_operacion: '1', emisoras: [{ ...corp, valor_nominal: '25.00', numero_acciones: '2.00',
    vendedores: [{ ...person, numero_acciones_vendidas: '2.00' }], compradores: [{ ...corp, numero_acciones_compradas: '2.00' }] }],
    liquidaciones: [{ ...money, fecha_pago: '2026-11-15', forma_pago: '1', instrumento_monetario: '1' }] } },
  FIDEICOMISO: { tag: 'constitucion_modificacion_fideicomiso', value: { tipo_movimiento: '1', tipo_fideicomiso: '1', identificador_fideicomiso: 'QA-1',
    denominacion_razon: 'FIDUCIARIA QA', monto_patrimonio: '50.00',
    fideicomitentes: [{ ...person, tipo_movimiento_fideicomitente: '1', patrimonios: [{ tipo: 'MONETARIO', ...money }] }],
    beneficiarios: [{ datos_fideicomisarios_determinados: 'SI', personas: [beneficiary] }], comite: { comite_tecnico: 'SI', modificacion_comite_tecnico: 'NO' } } },
  CESION_DERECHOS: { tag: 'cesion_derechos_fideicomitente_fideicomisario', value: { tipo_cesion: '1', identificador_fideicomiso: 'QA-1', denominacion_razon: 'FIDUCIARIA QA',
    cedente: person, cesionario: corp, monto_cesion: '50.00' } },
  MUTUO_CREDITO: { tag: 'contrato_mutuo_credito', value: { tipo_otorgamiento: '2', acreedores: [corp], deudores: [person], liquidaciones: [money],
    garantias: [{ tipo_garantia: '2', bien: { tipo_inmueble: '1', valor_referencia: '75.00', codigo_postal: '63730', folio_real: 'QA-1' },
      garante_distinto: true, garante: corp }, { tipo_garantia: '3', garante_distinto: false }, { tipo_garantia: '99', bien: { descripcion_garantia: 'BIEN QA' }, garante_distinto: false }] } },
  AVALUO: { tag: 'avaluo', value: { calidad_fedatario: 'CORREDOR_PUBLICO', tipo_bien: '99', descripcion: 'BIEN QA', valor_avaluo: '50.00', propietario_solicita: 'NO', propietario: person } },
} satisfies Record<PldFepFamily, { tag: string; value: object }>;
const generate = (family: PldFepFamily, patch: Record<string, unknown> = {}, catalogs: Record<string, unknown> = familyCatalogs, date = now) => {
  const { tag, value } = cases[family];
  return generatePldFepFamily(family, { ...context, [tag]: { ...value, ...patch } }, catalogs, date);
};
const families = Object.keys(cases) as PldFepFamily[];

describe('Avisos FEP ordinarios, familias 4 a 10', () => {
  it('el inventario coincide con las siete referencias fijadas', () => {
    expect(PLD_FEP_ADDITIONAL.map(item => item.family)).toEqual(families);
    for (const field of ['sampleSha', 'templateSha'] as const) {
      expect(new Set(PLD_FEP_ADDITIONAL.map(item => item[field])).size).toBe(7);
    }
  });
  it.each(families)('produce archivo físico repetible y con un único nodo de la modalidad %s', async (family) => {
    const result = await generate(family);
    const dir = await mkdtemp(path.join(tmpdir(), 'pravia-fep-family-'));
    try {
      const location = path.join(dir, result.fileName);
      await writeFile(location, result.bytes, { flag: 'wx', mode: 0o600 });
      const actual = await readFile(location);
      await expect(validatePldFepXml(actual)).resolves.toBeUndefined();
      const doc = new DOMParser().parseFromString(actual.toString(), 'application/xml');
      const activity = doc.getElementsByTagNameNS(doc.documentElement!.namespaceURI!, 'tipo_actividad')[0];
      expect(activity.childNodes.length).toBe(1);
      expect(activity.firstChild?.nodeName).toBe(cases[family].tag);
      const digest = (data: Buffer) => createHash('sha256').update(data).digest('hex');
      expect(digest(actual)).toBe(digest((await generate(family)).bytes));
      await expect(generate(family, {}, familyCatalogs, new Date('2027-06-02T18:00:00Z'))).rejects.toMatchObject({ code: 'H6_PLD_XSD_OUT_OF_WINDOW' });
    } finally { await rm(dir, { recursive: true }); }
  });
  it.each([
    ['FUSION', { fusionante_determinadas: 'NO' }, 'fusion.fusionante'],
    ['ESCISION', { escindidas_determinadas: 'NO' }, 'escision.escindidas'],
    ['COMPRAVENTA_ACCIONES', { liquidaciones: [{ ...money, fecha_pago: '2026-11-15', forma_pago: '2' }] }, 'compra_venta_acciones.liquidaciones[1].instrumento_monetario'],
    ['FIDEICOMISO', { beneficiarios: [{ datos_fideicomisarios_determinados: 'NO', personas: [beneficiary] }] }, 'constitucion_modificacion_fideicomiso.beneficiarios[1].personas'],
    ['FIDEICOMISO', { tipo_fideicomiso: '4' }, 'constitucion_modificacion_fideicomiso.descripcion'],
    ['CESION_DERECHOS', { identificador_fideicomiso: '' }, 'cesion_derechos_fideicomitente_fideicomisario'],
    ['MUTUO_CREDITO', { tipo_otorgamiento: '1' }, 'contrato_mutuo_credito.garantias'],
    ['MUTUO_CREDITO', { garantias: [{ tipo_garantia: '3', garante_distinto: true }] }, 'contrato_mutuo_credito.garantias[1].garante'],
    ['AVALUO', { propietario_solicita: 'SI' }, 'avaluo.propietario'],
    ['AVALUO', { calidad_fedatario: 'NOTARIO_PUBLICO' }, 'avaluo.calidad_fedatario'],
  ] as const)('no satisface %s sólo por pasar XSD: %j', async (family, patch, field) => {
    await expect(generate(family, patch)).rejects.toMatchObject({ code: 'H6_PLD_FIELD_INVALID', detail: { field } });
  });
  it('acepta explícitamente entidades no determinadas y mutuo sin garantía', async () => {
    await expect(generate('FUSION', { fusionante_determinadas: 'NO', fusionante: null })).resolves.toBeDefined();
    await expect(generate('ESCISION', { escindidas_determinadas: 'NO', escindidas: [], escindente: { ...corp, escindente_subsiste: 'NO' } })).resolves.toBeDefined();
    await expect(generate('MUTUO_CREDITO', { tipo_otorgamiento: '1', garantias: [] })).resolves.toBeDefined();
    await expect(generate('AVALUO', { propietario_solicita: 'SI', propietario: null })).resolves.toBeDefined();
  });
  it('bloquea un catálogo inexistente y comprueba el CP en la revisión fijada', async () => {
    await expect(generate('FUSION', {}, { ...familyCatalogs, tipo_fusion: null })).rejects.toMatchObject({ code: 'H6_PLD_CATALOG_NOT_CONFIGURED' });
    await expect(generate('MUTUO_CREDITO', {}, { ...familyCatalogs, codigo_postal: ['63731'] })).rejects.toMatchObject({ code: 'H6_PLD_FIELD_INVALID' });
  });
});

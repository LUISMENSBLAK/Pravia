import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { generateDeclaranotVulnerableActivity, validateDeclaranotVulnerableActivity } from './declaranotVulnerableActivity';

const address = { entidad_federativa: '4', calle: 'CALLE QA', numero_exterior: '10', codigo_postal: '31215', colonia_sat: 'COLONIA QA', localidad: 'LOCALIDAD QA' };
const catalog = { prioridad: ['1'], tipo_alerta: ['9999'], pregunta_binaria: ['1', '2'], tipo_cesion: ['1', '2'], nacionalidad: ['MX', 'AO'], entidad_federativa: ['4'],
  actividad_persona_fisica: ['1110100'], actividad_persona_moral: ['1500001'], tipo_domicilio: ['1', '2'], colonias_por_cp: [address], tipo_inmueble_av: ['1', '9'],
  tipo_inmueble_requiere_descripcion: ['9'], forma_pago_av: ['1'], instrumento_monetario: ['99'], moneda_av: ['1'], cesiones_requieren_liquidacion: ['1'] };
const applicant = { rfc: 'GARA900101AA1' };
const person = { ...applicant, tipo_persona: 'FISICA', nacionalidad: 'MX', actividad: '1110100', tipo_domicilio: '1', domicilio_nacional: address };
const corporation = { tipo_persona: 'MORAL', rfc: 'GAA010101AA1', razon_social: 'PERSONA MORAL SINTÉTICA', fecha_constitucion: '2001-01-01', nacionalidad: 'MX', actividad: '1500001', tipo_domicilio: '1', domicilio_nacional: address, representantes: [applicant] };
const trust = { tipo_persona: 'FIDEICOMISO', rfc: 'GAB010101BB1', razon_social_fiduciario: 'FIDUCIARIO SINTÉTICO', referencia_fideicomiso: 'PROY-QA', tipo_domicilio: '2', domicilio_extranjero: { pais: 'AO', estado: 'ESTADO', ciudad: 'CIUDAD', calle: 'CALLE QA', numero_exterior: '1', codigo_postal: '12345' }, representantes: [applicant] };
const pay = { fecha_pago: '2026-10-28', forma_pago: '1', instrumento_monetario: '99', moneda: '1', monto_mxn: '10000.25' };
const asset = { tipo_inmueble: '1', valor_pactado_mxn: '10000.25', superficie_terreno: '113.25', superficie_construida: '0', folio_o_antecedente: 'FR-QA-001',
  numero_instrumento: 'INSTR-QA', valor_avaluo_o_catastral: '8700.00', domicilio: address, liquidaciones: [pay] };
const operation = { fecha_acto: '2026-10-28', tipo_cesion: '1', adquirentes: [person, corporation, trust], transmitentes: [person, corporation, trust], inmuebles: [asset] };
const fixture = { ejercicio: '2026', fecha_operacion: '2026-10-28', referencia: 'QA-28', prioridad: '1', tipo_alerta: '9999', descripcion_alerta: 'PRUEBA SIN VALIDEZ',
  solicitantes: [applicant], operaciones_acumuladas: '2', operaciones: [operation] };

describe('DeclaraNOT 28 normal, actividad vulnerable inmobiliaria', () => {
  it('genera TXT físico reproducible con ambas partes, representantes y liquidación unidos a sus padres', () => {
    const result = generateDeclaranotVulnerableActivity(fixture, catalog);
    const target = path.join(mkdtempSync(path.join(tmpdir(), 'declaranot-28-qa-')), result.fileName);
    writeFileSync(target, result.bytes, { mode: 0o600 });
    const bytes = readFileSync(target);
    const lines = bytes.toString().trimEnd().split('\r\n');
    const record = (key: string) => lines.find(line => line.startsWith(key))!.split(':')[1].split('|');
    const fingerprint = (data: Buffer) => createHash('sha256').update(data).digest('hex');
    expect(lines[0]).toBe('Configuracion:2026|001|035|28|28/10/2026');
    expect(lines[1]).toBe('930001-DatosIdentificacion:');
    expect(record('930006').length).toBe(29);
    expect(record('930016')).toHaveLength(17);
    expect(record('930016')[15]).toBe(record('930005')[2]);
    expect(record('930017')[5]).toBe(record('930016')[16]);
    expect(record('930008')[6]).toBe(record('930007')[26]);
    expect(record('930015')[6]).toBe(record('930014')[24]);
    expect(fingerprint(bytes)).toBe(fingerprint(generateDeclaranotVulnerableActivity(fixture, catalog).bytes));
    expect(() => validateDeclaranotVulnerableActivity(bytes, catalog)).not.toThrow();
    const tampered = [...lines];
    tampered[tampered.findIndex(line => line.startsWith('930015'))] = tampered.find(line => line.startsWith('930015'))!.replace(record('930014')[24], record('930007')[26]);
    expect(() => validateDeclaranotVulnerableActivity(Buffer.from(tampered.join('\r\n')), catalog)).toThrow(/representante no corresponde/i);
  });
  it('separa varios actos y soporta una liquidación sin forma/instrumento en el tipo configurado', () => {
    const second = { ...operation, fecha_acto: '2026-10-27', tipo_cesion: '2', inmuebles: [{ ...asset, folio_o_antecedente: 'FR-QA-002',
      liquidaciones: [{ fecha_pago: '2026-10-27', moneda: '1', monto_mxn: '10000.25' }] }] };
    const { bytes } = generateDeclaranotVulnerableActivity({ ...fixture, operaciones_acumuladas: '1', operaciones: [operation, second] }, catalog);
    expect(bytes.toString()).toContain('930017-Datos inmuebles liquidaciones-grid:27/10/2026|||1|10000.25|');
  });
  it.each([
    ['complementaria no homologada', { tipo_declaracion: '002' }], ['folio previo en normal', { folio_aviso_previo: 'QA-100' }],
    ['alerta sin descripción', { descripcion_alerta: '' }], ['sin solicitante', { solicitantes: [] }],
    ['persona moral sin representante', { operaciones: [{ ...operation, adquirentes: [{ ...corporation, representantes: [] }] }] }],
    ['sin forma de liquidación exigida', { operaciones: [{ ...operation, inmuebles: [{ ...asset, liquidaciones: [{ ...pay, forma_pago: '' }] }] }] }],
    ['colonia incompatible', { operaciones: [{ ...operation, inmuebles: [{ ...asset, domicilio: { ...address, colonia_sat: 'OTRA' } }] }] }],
  ])('bloquea %s', (_reason, overrides) => expect(() => generateDeclaranotVulnerableActivity({ ...fixture, ...overrides }, catalog)).toThrow());
});

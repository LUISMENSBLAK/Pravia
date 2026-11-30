import { describe, expect, it } from 'vitest';
import { generateDeclaranotIdentification, validateDeclaranotIdentification } from './declaranotIdentification';

const address = { entidad_federativa: '18', calle: 'CALLE QA', numero_exterior: '42', codigo_postal: '63730', colonia_sat: 'COLONIA SINTÉTICA' };
const domestic = { tipo_socio: '1', rfc: 'QAZ000305QA1', razon_social: 'SOCIEDAD QA', domicilio: address };
const foreignPerson = { tipo_socio: '2', rfc: 'EXTF900101000', nombre: 'PERSONA QA', apellido_paterno: 'PRUEBA', nacionalidad: 'AG',
  fecha_nacimiento: '1980-10-10', documento_oficial: 'PASAPORTE', folio: 'QA-01' };
const foreignCompany = { tipo_socio: '2', rfc: 'EXT990101000', razon_social: 'ENTIDAD QA', nacionalidad: 'DZ' };
const catalogs = { tipo_socio: ['1', '2'], nacionalidad: ['AG', 'DZ'], colonias_por_cp: [address] };
const input = { ejercicio: '2026', fecha_operacion: '2026-11-30', numero_escritura: 'QA-1', fecha_escritura: '2026-11-25',
  domicilio_sociedad: address, socios: [domestic, foreignCompany, foreignPerson] };
const generate = (patch: Record<string, unknown> = {}) => generateDeclaranotIdentification({ ...input, ...patch }, catalogs);
describe('DeclaraNOT 27 normal, páginas 26–29 del manual de carga y guía del SAT', () => {
  it('produce campos en el orden de las cuatro clases de registro y 18 posiciones por socio', () => {
    const { bytes, fileName } = generate();
    expect(fileName).toBe('DeclaraNOT-27-identificacion.txt');
    const lines = bytes.toString('utf8').trimEnd().split('\r\n');
    expect(lines.slice(0, 4)).toEqual([
      'Configuracion:2026|001|035|27|30/11/2026',
      '950001-DatosEscritura:QA-1|25/11/2026',
      '950002-DatosSociedad:',
      '950003-DomicilioSociedad:18|CALLE QA|42||63730|COLONIA SINTÉTICA|',
    ]);
    expect(lines[4]).toBe('950004-DatosSocios-grid:1|QAZ000305QA1|||||18|CALLE QA|42||63730|COLONIA SINTÉTICA||SOCIEDAD QA||||');
    expect(lines[5]).toBe('950004-DatosSocios-grid:2|EXT990101000||||||||||||ENTIDAD QA|DZ|||');
    expect(lines[6]).toBe('950004-DatosSocios-grid:2|EXTF900101000|PERSONA QA|PRUEBA|||||||||||AG|10/10/1980|PASAPORTE|QA-01');
    expect(generate().bytes).toEqual(bytes);
    expect(() => validateDeclaranotIdentification(Buffer.from(bytes.toString().replace('950002-DatosSociedad:', '950003-DomicilioSociedad:')), catalogs)).toThrow();
    expect(() => validateDeclaranotIdentification(Buffer.concat([Buffer.from([239,187,191]), bytes]), catalogs)).toThrow();
  });
  it.each([
    { socios: [] }, { tipo_declaracion: '002' }, { domicilio_sociedad: { ...address, colonia_sat: 'OTRA' } },
    { socios: [{ ...foreignPerson, folio: '' }] }, { socios: [{ ...foreignCompany, nacionalidad: 'XX' }] },
    { socios: [foreignPerson, foreignPerson] }, { socios: [foreignPerson, { ...foreignPerson, rfc: 'EXTF900101002' }] },
    { socios: [{ ...domestic, rfc: '', razon_social: '' }] }, { numero_escritura: 'QA|1' },
  ])('bloquea un archivo incompleto o de otra variante: %j', patch => {
    expect(() => generate(patch)).toThrow(expect.objectContaining({ code: 'H6_DECLARANOT_INVALID' }));
  });
  it('no reemplaza el catálogo DeclaraNOT con una lista inferida', () => {
    expect(() => generateDeclaranotIdentification(input, { ...catalogs, colonias_por_cp: null }))
      .toThrow(expect.objectContaining({ code: 'H6_DECLARANOT_CATALOG_NOT_CONFIGURED' }));
  });
});

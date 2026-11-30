import { describe, expect, it } from 'vitest';
import { cotejarIneCurp, ineCurpDigest } from './ineCurpCotejo';

const curp = 'GARA900101HDFRBC09';
const otherReading = 'GARA900101HDFRBCO9';
const sha = 'a'.repeat(64);
const shaConstancia = 'b'.repeat(64);
const ine = { document_id: 'frente', sha256: sha, warnings: ['CURP_CARACTER_AMBIGUO'],
  curp_binding: { digest: ineCurpDigest(otherReading, sha), page: 2, ambiguousPair: '0O' as const } };
const support = { document_id: 'constancia', sha256: shaConstancia, curp };
const name = { campo: 'nombre', valor: 'PERSONA SINTÉTICA', confianza: 'LECTURA_CLARA', documento_id: 'frente' };
const field = (valor = curp, documento_id = 'constancia') => ({ campo: 'curp', valor, confianza: 'LECTURA_CLARA', documento_id, pagina: 1 });

describe('cotejo del carácter ambiguo de una INE', () => {
  it('propone la lectura independiente compatible y señala la página del cotejo', () => {
    expect(cotejarIneCurp([name, field(), field(otherReading, 'frente')], { ine: [ine], supporting: [support] })).toEqual({
      fields: [name, field()], warnings: [expect.stringMatching(/2.*Confirma.*no es una consulta a RENAPO/)],
    });
  });
  it('no utiliza coincidencia de nombre, otra lectura de ese documento ni un archivo copiado', () => {
    expect(cotejarIneCurp([name, field()], { ine: [ine] }).fields).toEqual([name]);
    expect(cotejarIneCurp([name, field(curp, 'frente')], { ine: [ine], supporting: [{ ...support, document_id: 'frente' }] }).fields).toEqual([name]);
    expect(cotejarIneCurp([name, field()], { ine: [ine], supporting: [{ ...support, sha256: sha }] }).fields).toEqual([name]);
  });
  it('no acepta un valor distinto del extraído localmente o fuera del par visible', () => {
    expect(cotejarIneCurp([name, field(otherReading)], { ine: [ine], supporting: [support] }).fields).toEqual([name]);
    const unrelatedCharacter = 'GARA900101HDFRBCA9';
    expect(cotejarIneCurp([name, field(unrelatedCharacter)], { ine: [ine], supporting: [{ ...support, curp: unrelatedCharacter }] }).fields).toEqual([name]);
  });
  it('no resuelve discrepancias entre constancias ni sustituye un valor confirmado', () => {
    const csf = { document_id: 'csf', sha256: 'c'.repeat(64), curp: otherReading };
    expect(cotejarIneCurp([name, field(), field(otherReading, 'csf')], { ine: [ine], supporting: [support, csf] }).fields).toEqual([name]);
    expect(cotejarIneCurp([name, field()], { ine: [ine], supporting: [support], confirmedCurp: otherReading })).toEqual({
      fields: [name], warnings: [expect.stringContaining('Se conserva la CURP de la ficha')],
    });
  });
  it('conserva los demás campos si no puede vincular el identificador y no exige INE en otros flujos', () => {
    expect(cotejarIneCurp([name, field()], { ine: [{ ...ine, curp_binding: undefined }], supporting: [support] }).fields).toEqual([name]);
    expect(cotejarIneCurp([name, field()], {}).fields).toEqual([name, field()]);
  });
});

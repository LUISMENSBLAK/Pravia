import { describe, expect, it } from 'vitest';
import { corroborateIneValidity, mrzCheckDigit, readIneMrz, readIneMrzExpiry, readInePrintedIssue, readInePrintedValidity, readIneVisibleHolder, readPassportMrz, readPassportMrzName } from './machineReadableIdentity';

const first = 'P<MEXFICTICIA<<PERSONA<<<<<<<<<<<<<<<<<<<<<<'.padEnd(44,'<');
const folio = 'Z12345678';
const second = `${folio}${mrzCheckDigit(folio)}MEX900101${mrzCheckDigit('900101')}F360101${mrzCheckDigit('360101')}<<<<<<<<<<<<<<<`;
const fullSecond = second + mrzCheckDigit(second.slice(0,10) + second.slice(13,20) + second.slice(21,43));
const cic = '065123456';
const ocr = '0567000012345';
const reverse = `IDMEX${cic}${mrzCheckDigit(cic)}<<${ocr}`;
const birth = '900101';
const expires = '361231';
const middle = `${birth}${mrzCheckDigit(birth)}H${expires}${mrzCheckDigit(expires)}MEX<<<<<<<<<<<`;
const checkedMiddle = middle + mrzCheckDigit(reverse.slice(5) + middle.slice(0, 7) + middle.slice(8, 15) + middle.slice(18, 29));
const holder = 'PRUEBA LOCAL ELISA';
const last = 'PRUEBA<LOCAL<<ELISA<<<<<<<<<<<';

describe('Lectura mecánica de documentos sin corrección de caracteres', () => {
  it('devuelve los nueve caracteres del folio de pasaporte, nunca el verificador', () => {
    expect(readPassportMrz(`${first}\n${fullSecond}`)?.folio).toBe(folio);
    expect(readPassportMrz(`${first}\n${fullSecond.slice(0,28)}`)?.folio).toBe(folio);
    expect(readPassportMrz(`${first}\n${fullSecond.replace(folio, 'Z12345679')}`)).toBeUndefined();
    expect(readPassportMrz(fullSecond)).toBeUndefined();
  });
  it('conserva los grupos de nombre de la zona mecánica sin separar apellidos compuestos', () => {
    const nameLine = 'P<MEXDE<LA<TORRE<PRUEBA<<ELISA<MARIA'.padEnd(44, '<');
    expect(readPassportMrzName(`${nameLine}\n${fullSecond}`)).toEqual({ given: 'ELISA MARIA', family: 'DE LA TORRE PRUEBA', issuer: 'MEX' });
    expect(readPassportMrzName(nameLine)).toBeUndefined();
    expect(readPassportMrzName(`${nameLine}\n${fullSecond.replace(folio, 'Z12345679')}`)).toBeUndefined();
    expect(readPassportMrzName(`${nameLine}\n${fullSecond}\n${first}\n${fullSecond}`)).toBeUndefined();
  });
  it('separa CIC y OCR aun con espacios y conserva ceros iniciales', () => {
    expect(readIneMrz(reverse.split('').join(' '))).toEqual({ cic:`IDMEX${cic}`,ocr });
    expect(readIneMrz(reverse.replace(cic,'065123457'))).toBeUndefined();
    expect(readIneMrz(reverse.slice(0,-1))).toBeUndefined();
    expect(readIneMrz(`${reverse}\n${reverse.slice(0,-1)}6`)).toBeUndefined();
  });
  it('la fecha del reverso requiere los tres controles y un nombre mecánico completo', () => {
    expect(readIneMrzExpiry(`${reverse}\n${checkedMiddle}\n|» ${last}`)).toEqual({ cic: `IDMEX${cic}`, expiry: expires, birth, holder });
    expect(readIneMrzExpiry(`${reverse}\n${checkedMiddle.slice(0, -1)}${(Number(checkedMiddle[29]) + 1) % 10}\n${last}`)).toBeUndefined();
    expect(readIneMrzExpiry(`${reverse}\n${checkedMiddle.replace(expires, '360230')}\n${last}`)).toBeUndefined();
    expect(readIneMrzExpiry(`${reverse}\n${checkedMiddle}`)).toBeUndefined();
    expect(readIneVisibleHolder('NOMBRE\nPRUEBA\nLOCAL\nELISA\nDOMICILIO\nFECHA DE NACIMIENTO\n01/01/1990')).toEqual({ holder, birth });
    expect(readIneVisibleHolder('NOMBRE\nPRUEBA\nLOCAL\nELISA\nDOMICILIO\nFECHA DE REGISTRO\n01/01/1990')).toBeUndefined();
  });
  it('coteja vigencia de anverso y reverso sin combinar titulares, nacimientos o credenciales distintas', () => {
    const front = { documentId: 'front', filename: 'Frente QA.jpg', page: 1, startYear: '2026', holder, birth };
    const proof = readIneMrzExpiry(`${reverse}\n${checkedMiddle}\n${last}`)!;
    const back = { ...proof, documentId: 'back', filename: 'Reverso QA.jpg', page: 1 };
    expect(corroborateIneValidity([front], [back])).toMatchObject({ issue: '2026-01-01', expiry: '2036-12-31', front: { documentId:'front' }, reverse: { documentId:'back' } });
    expect(corroborateIneValidity([front], [{ ...back, birth: '910101' }])).toBeUndefined();
    expect(corroborateIneValidity([front], [{ ...back, holder: 'PRUEBA LOCAL ELENA' }])).toBeUndefined();
    expect(corroborateIneValidity([front], [back, { ...back, cic: 'IDMEX987654321' }])).toBeUndefined();
    expect(corroborateIneValidity([{ ...front, startYear: '2025' }], [back])).toBeUndefined();
    expect(corroborateIneValidity([front], [{ ...back, expiry: '361230' }])).toBeUndefined();
    expect(corroborateIneValidity([front], [])).toBeUndefined();
  });
  it('no convierte un dígito en letra aunque el control coincida, salvo cotejo visual independiente', () => {
    const ambiguous = `5${fullSecond.slice(1)}`;
    expect(readPassportMrz(`${first}\n${ambiguous}`)).toBeUndefined();
    expect(readPassportMrz(`NÚMERO DE PASAPORTE: ${folio}\n${first}\n${ambiguous}`)?.folio).toBe(folio);
  });
  it('recupera vencimiento del intervalo rotulado, no del año de registro o intervalo contradictorio', () => {
    expect(readInePrintedValidity('AÑO DE REGISTRO 1999\nVIGENCIA\n2026 – 2036')).toMatchObject({year:'2036'});
    expect(readInePrintedValidity('AÑO DE REGISTRO 2026 – 2036')).toBeUndefined();
    expect(readInePrintedValidity('VIGENCIA 2026 - 2036\nVIGENCIA 2025 - 2035')).toBeUndefined();
  });
  it('sólo propone año de expedición con rótulo explícito y no lo confunde con registro o vigencia', () => {
    expect(readInePrintedIssue('AÑO DE REGISTRO 1999\nAÑO DE EMISIÓN: 2026\nVIGENCIA 2026 - 2036')).toMatchObject({ year: '2026' });
    for (const text of ['AÑO DE REGISTRO 2026', 'EMISIÓN 2026\nEXPEDICIÓN 2025', 'FECHA DE EXPEDICIÓN 2026-03-10']) expect(readInePrintedIssue(text)).toBeUndefined();
    expect(readInePrintedIssue('AÑO DE REGISTRO 1999\nVIGENCIA 2023 - 2033')).toMatchObject({ year: '2023' });
    expect(readInePrintedIssue('FECHA DE EXPEDICIÓN 2026-03-10\nVIGENCIA 2026-2036')).toBeUndefined();
    expect(readInePrintedValidity('VIGENCIA 2023-2033\nVIGENCIA 2024-2033')).toBeUndefined();
  });
});

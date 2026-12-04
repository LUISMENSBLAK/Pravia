import { describe, expect, it } from 'vitest';
import { corroboratedCfeRecipient, isCfeReceipt, readCfeRecipientBlock } from './cfeReceipt';

const block = ['— PRUEBA MUESTRA PERSONA QA X X', 'CALLE DE PRUEBA 178. X ,', 'COLONIA SINTÉTICA',
  'LOCALIDAD DE PRUEBA. C.P. 63001 L L', 'LOCALIDAD DE PRUEBA, NAY. L L'].join('\n');

describe('Recibo CFE: bloque del abonado', () => {
  it('exige marca de recibo y no confunde el código del emisor con el del abonado', () => {
    expect(isCfeReceipt('COMISIÓN FEDERAL DE ELECTRICIDAD\nTOTAL A PAGAR')).toBe(true);
    expect(isCfeReceipt('CFE SUMINISTRADOR DE SERVICIOS BÁSICOS\nComunicado de prensa')).toBe(false);
    expect(readCfeRecipientBlock('CFE\nDirección de oficinas\nCódigo postal 06000')).toBeUndefined();
    expect(readCfeRecipientBlock(block)).toMatchObject({ titular_literal:'PRUEBA MUESTRA PERSONA QA',
      calle:'CALLE DE PRUEBA', numero_exterior:'178', codigo_postal:'63001', localidad:'LOCALIDAD DE PRUEBA', estado:'Nayarit' });
  });

  it('rechaza un número incompleto o sin cotejo y no inventa municipio', () => {
    expect(readCfeRecipientBlock(block.replace('178.', '1.78.'))).toBeUndefined();
    expect(corroboratedCfeRecipient([block, block.replace('178.', '179.')])).toBeUndefined();
    const result = corroboratedCfeRecipient([block, block.replace(' X ,', ''), block.replace('178.', '179.')]);
    expect(result).toMatchObject({ numero_exterior:'178' });
    expect(result).not.toHaveProperty('municipio');
  });
});

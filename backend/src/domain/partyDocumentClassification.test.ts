import { describe, expect, it } from 'vitest';
import { classifyPartyDocument, partyDocumentCategory, partyDocumentSingleSlot } from './partyDocumentClassification';

describe('Categorías documentales coexistentes', () => {
  it.each(['INE', 'PASAPORTE', 'TARJETA_RESIDENTE', 'CURP', 'OTROS'])('ida/vuelta sin renombrar ni reclasificar automáticamente: %s', value => {
    expect(partyDocumentCategory(classifyPartyDocument(value))).toBe(value);
  });
  it('identificación antigua o subcategoría no relacionada conserva su clasificación', () => {
    expect(partyDocumentCategory({ categoria: 'IDENTIFICACION' })).toBe('IDENTIFICACION');
    expect(partyDocumentCategory({ categoria: 'CURP', subcategoria: 'PASAPORTE' })).toBe('CURP');
  });
  it('INE/pasaporte/residencia ocupan plazas distintas; reformas y poderes múltiples no se sustituyen arbitrariamente', () => {
    expect(new Set(['INE', 'PASAPORTE', 'TARJETA_RESIDENTE'].map(value => partyDocumentCategory(classifyPartyDocument(value)))).size).toBe(3);
    expect(['INE', 'PASAPORTE', 'TARJETA_RESIDENTE', 'ACTA_CONSTITUTIVA'].every(partyDocumentSingleSlot)).toBe(true);
    expect(['REFORMAS', 'PODERES', 'ASAMBLEAS', 'OTROS', 'IDENTIFICACION'].some(partyDocumentSingleSlot)).toBe(false);
  });
  it('no admite categorías arbitrarias ni nombres de archivo como clasificación', () => {
    expect(() => classifyPartyDocument('CURP.pdf')).toThrow('categoría');
    expect(() => classifyPartyDocument('')).toThrow('categoría');
    expect(() => classifyPartyDocument('__proto__')).toThrow('categoría');
  });
});

import { TipoDocumentoCompareciente } from '@prisma/client';

const identityKinds: Record<string, { categoria: TipoDocumentoCompareciente; subcategoria: string }> = {
  INE: { categoria: 'IDENTIFICACION', subcategoria: 'INE' },
  PASAPORTE: { categoria: 'IDENTIFICACION', subcategoria: 'PASAPORTE' },
  TARJETA_RESIDENTE: { categoria: 'DOCUMENTO_MIGRATORIO', subcategoria: 'TARJETA_RESIDENTE' },
};

/** Use the existing relation subtype: no renaming of blobs or destructive
 * enum migration, and old unclassified identifications remain readable. */
export function classifyPartyDocument(value: string): { categoria: TipoDocumentoCompareciente; subcategoria: string | null } {
  if (Object.prototype.hasOwnProperty.call(identityKinds, value)) return identityKinds[value];
  if (!Object.values(TipoDocumentoCompareciente).includes(value as TipoDocumentoCompareciente)) throw new Error('La categoría documental seleccionada no es válida.');
  return { categoria: value as TipoDocumentoCompareciente, subcategoria: null };
}

export function partyDocumentCategory(document: { categoria: string; subcategoria?: string | null }) {
  const subtype = document.subcategoria && Object.prototype.hasOwnProperty.call(identityKinds, document.subcategoria) ? identityKinds[document.subcategoria] : undefined;
  return subtype?.categoria === document.categoria ? document.subcategoria! : document.categoria;
}

export function partyDocumentSingleSlot(category: string) {
  return ['INE', 'PASAPORTE', 'TARJETA_RESIDENTE', 'CURP', 'RFC', 'CONSTANCIA_FISCAL', 'COMPROBANTE_DOMICILIO', 'ACTA_NACIMIENTO', 'ACTA_MATRIMONIO', 'REGIMEN_MATRIMONIAL', 'ACTA_CONSTITUTIVA'].includes(category);
}

export function occupiedPartyDocumentError() {
  return Object.assign(new Error('Ya existe un documento vigente de esta categoría. Selecciona cuál sustituir y confirma enviarlo al historial; no se modificó ningún archivo.'), { status: 409, code: 'DOCUMENT_CATEGORY_OCCUPIED' });
}

import { TipoDocumentoCompareciente } from '@prisma/client';
import { partySource, type PartySource } from './partyDocumentPolicy';

const identityKinds: Record<string, { categoria: TipoDocumentoCompareciente; subcategoria: string }> = {
  INE: { categoria: 'IDENTIFICACION', subcategoria: 'INE' },
  PASAPORTE: { categoria: 'IDENTIFICACION', subcategoria: 'PASAPORTE' },
  TARJETA_RESIDENTE: { categoria: 'DOCUMENTO_MIGRATORIO', subcategoria: 'TARJETA_RESIDENTE' },
  GENERALES: { categoria: 'OTROS', subcategoria: 'GENERALES' },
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
  return ['INE', 'PASAPORTE', 'TARJETA_RESIDENTE', 'CURP', 'RFC', 'CONSTANCIA_FISCAL', 'COMPROBANTE_DOMICILIO', 'ACTA_NACIMIENTO', 'ACTA_MATRIMONIO', 'REGIMEN_MATRIMONIAL', 'ACTA_CONSTITUTIVA', 'GENERALES'].includes(category);
}

const categories: Partial<Record<PartySource, string>> = {
  INE: 'INE', PASSPORT: 'PASAPORTE', CSF: 'CONSTANCIA_FISCAL', CURP: 'CURP',
  BIRTH: 'ACTA_NACIMIENTO', MARRIAGE: 'ACTA_MATRIMONIO', ADDRESS: 'COMPROBANTE_DOMICILIO', GENERAL: 'GENERALES',
};

/** Only an unambiguous reading of this original can occupy an empty slot.
 * Never promote a ZIP member, overwrite a manual choice or pick a winner
 * between two originals of the same kind by array order. */
export function partyClassificationPlan(
  documents: Array<{ id: string; category: string; manual?: boolean }>,
  readings: Array<{ documento_id: string; tipo_documental: string }> = [],
) {
  const candidates = documents.flatMap(doc => {
    if (doc.manual || !['OTROS', 'OTRO', 'IDENTIFICACION'].includes(doc.category)) return [];
    const kinds = new Set(readings.filter(r => r.documento_id === doc.id).flatMap(r => { const kind = partySource(r.tipo_documental); return kind ? [kind] : []; }));
    const [kind] = kinds;
    if (!kind || kinds.size !== 1 || (doc.category === 'IDENTIFICACION' && !['INE', 'PASSPORT'].includes(kind))) return [];
    const category=categories[kind];
    return category?[{ id: doc.id, category }]:[];
  });
  return candidates.map(item => ({ ...item, occupied: documents.some(doc => doc.category === item.category) ||
    candidates.some(other => other.id !== item.id && other.category === item.category) }));
}

export function occupiedPartyDocumentError() {
  return Object.assign(new Error('Ya existe un documento vigente de esta categoría. Selecciona cuál sustituir y confirma enviarlo al historial; no se modificó ningún archivo.'), { status: 409, code: 'DOCUMENT_CATEGORY_OCCUPIED' });
}

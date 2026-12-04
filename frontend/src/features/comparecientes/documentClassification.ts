export const documentCategories = [
  ['OTROS', 'Otro / no determinado'], ['GENERALES', 'Formato de generales / Anexo 3'], ['INE', 'INE / IFE'], ['PASAPORTE', 'Pasaporte'],
  ['TARJETA_RESIDENTE', 'Tarjeta de residente'], ['IDENTIFICACION', 'Identificación sin clasificar'],
  ['CURP', 'CURP'], ['CONSTANCIA_FISCAL', 'Constancia de situación fiscal'], ['RFC', 'RFC'],
  ['COMPROBANTE_DOMICILIO', 'Comprobante de domicilio'], ['ACTA_NACIMIENTO', 'Acta de nacimiento'],
  ['ACTA_MATRIMONIO', 'Acta de matrimonio'], ['REGIMEN_MATRIMONIAL', 'Régimen matrimonial'],
  ['DOCUMENTO_MIGRATORIO', 'Otro documento migratorio'], ['ACTA_CONSTITUTIVA', 'Acta constitutiva'],
  ['REFORMAS', 'Protocolización / reforma'], ['PODERES', 'Poderes'], ['INSCRIPCION_MERCANTIL', 'Inscripción mercantil'],
  ['ORGANIGRAMA', 'Organigrama'], ['ASAMBLEAS', 'Asambleas'],
] as const;
export const categoryLabel = (category?: string) => documentCategories.find(([value]) => value === category)?.[1] || category || 'Sin clasificar';
export const singleDocumentSlot = (category: string) => ['INE', 'PASAPORTE', 'TARJETA_RESIDENTE', 'CURP', 'RFC', 'CONSTANCIA_FISCAL', 'COMPROBANTE_DOMICILIO', 'ACTA_NACIMIENTO', 'ACTA_MATRIMONIO', 'REGIMEN_MATRIMONIAL', 'ACTA_CONSTITUTIVA', 'GENERALES'].includes(category);
export const classificationKey = (link: { categoria: string; subcategoria?: string | null }) =>
  (link.categoria === 'IDENTIFICACION' && ['INE', 'PASAPORTE'].includes(link.subcategoria || '')) || (link.categoria === 'OTROS' && link.subcategoria === 'GENERALES') || (link.categoria === 'DOCUMENTO_MIGRATORIO' && link.subcategoria === 'TARJETA_RESIDENTE') ? link.subcategoria! : link.categoria;

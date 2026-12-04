import { canonicalExtractedValue, isAbsentDocumentValue } from './documentExtraction';
import { hasValidIdentifierStructure } from './mexicanIdentity';

type Field = { campo: string; valor: string; fragmento: string };
const normalized = (value: string) => value.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase().replace(/\s+/gu, ' ').trim();
const empty = (value: string) => isAbsentDocumentValue(value) || /^(?:NINGUN[OA]?|NO ESPECIFICAD[OA]|SIN INFORMACION|SE DESCONOCE)$/u.test(normalized(value));

/** Read the labelled holder and general-data block of an individual Anexo 3.
 * The filename, later representatives and references to other documents are
 * not evidence. A native Word paragraph alone does not establish a page. */
export function readPartyGeneralForm(text: string): Field[] {
  const rows = text.split(/\r?\n/u).map(row => row.trim()).filter(Boolean).slice(0, 240);
  if (!rows.slice(0, 5).some(row => /^ANEXO\s+(?:3|III)\b/u.test(normalized(row)))) return [];
  const start = rows.findIndex(row => /^DATOS GENERALES\s*(?:\([^)]*\))?\s*:?$/u.test(normalized(row)));
  if (start < 1 || start > 35) return [];
  const startOfOtherPerson = /^(?:DATOS (?:DEL|DE LA|DE LOS) (?:REPRESENTANTE|APODERAD[OA]|CONYUGE|BENEFICIARI[OA]|SEGUNDO TITULAR)|REPRESENTANTE LEGAL|DOCUMENTO DE IDENTIFICACION|IDENTIFICACION OFICIAL)\b/u;
  const later = rows.findIndex((row, i) => i > start && startOfOtherPerson.test(normalized(row)));
  const end = Math.min(later === -1 ? rows.length : later, start + 55);
  const readRows = (segment: string[]) => segment.flatMap(fragmento => {
    const split = fragmento.indexOf(':');
    const valor = fragmento.slice(split + 1).trim();
    if (split <= 0 || !valor || valor.length > 200 || empty(valor)) return [];
    // Drop a final English translation of the label, not parentheses in the value.
    const label = normalized(fragmento.slice(0, split).replace(/(?:\s*\([^()]*\))+\s*$/u, '').trim());
    return [{ label, valor, fragmento }];
  });
  const names = readRows(rows.slice(0, start));
  const general = readRows(rows.slice(start + 1, end));
  const output: Field[] = [];
  const add = (campo: string, records: typeof general, label: RegExp, parse: (value: string) => string | undefined) => {
    const found = records.filter(record => label.test(record.label)).flatMap(record => {
      const valor = parse(record.valor);
      return valor ? [{ campo, valor, fragmento: record.fragmento }] : [];
    });
    if (new Set(found.map(field => normalized(canonicalExtractedValue(campo, field.valor)))).size === 1) output.push(found[0]);
  };
  const letters = (value: string) => /^[\p{L}\p{M}][\p{L}\p{M} '’.-]{1,89}$/u.test(value) ? value : undefined;
  add('nombre', names, /^NOMBRE(?:\(S\)|S)?$/u, letters);
  add('apellido_paterno', names, /^APELLIDO PATERNO$/u, letters);
  add('apellido_materno', names, /^APELLIDO MATERNO$/u, letters);
  if (!output.some(field => field.campo === 'nombre') || !output.some(field => field.campo === 'apellido_paterno')) return [];

  add('estado_civil', general, /^ESTADO CIVIL$/u, value => /^(?:SOLTER[OA]|CASAD[OA]|DIVORCIAD[OA]|VIUD[OA]|UNION LIBRE)$/u.test(normalized(value)) ? value : undefined);
  add('correo', general, /^(?:CORREO(?: ELECTRONICO)?|E-?MAIL)$/u, value => /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/u.test(value) ? value : undefined);
  add('telefono', general, /^(?:NUMERO(?:\(S\)|S)? DE )?(?:TELEFONO(?: FIJO| CELULAR| MOVIL)?|CELULAR)$/u, value => {
    if (!/^\+?[\d\s().-]+$/u.test(value)) return;
    const count = value.replace(/\D/gu, '').length;
    return count >= 10 && count <= 15 ? value : undefined;
  });
  add('escolaridad', general, /^(?:ESCOLARIDAD|NIVEL DE ESTUDIOS)$/u, letters);
  add('ocupacion', general, /^(?:OCUPACION|PROFESION|OCUPACION O PROFESION)$/u, letters);
  add('nacionalidad', general, /^(?:PAIS DE )?NACIONALIDAD$/u, letters);
  add('fecha_nacimiento', general, /^FECHA DE NACIMIENTO$/u, value => {
    const iso = canonicalExtractedValue('fecha_nacimiento', value);
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(iso)) return;
    const date = new Date(`${iso}T00:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? value : undefined;
  });
  add('rfc', general, /^(?:RFC|CLAVE DEL REGISTRO FEDERAL DE CONTRIBUYENTES)$/u, value => value.replace(/\s/gu, '').length === 13 && hasValidIdentifierStructure('rfc', value) ? value : undefined);
  add('curp', general, /^(?:CURP|CLAVE UNICA DE REGISTRO DE POBLACION)$/u, value => hasValidIdentifierStructure('curp', value) ? value : undefined);
  return output;
}

const addressLabels = {
  calle: /^(?:NOMBRE DE LA )?CALLE(?: O AVENIDA)?$/u,
  numero_exterior: /^NUMERO EXTERIOR$/u,
  numero_interior: /^NUMERO INTERIOR$/u,
  colonia: /^COLONIA(?: O URBANIZACION)?$/u,
  localidad: /^(?:LOCALIDAD|CIUDAD O POBLACION)$/u,
  municipio: /^(?:MUNICIPIO|MUNICIPIO O ALCALDIA)$/u,
  estado: /^(?:ESTADO|ENTIDAD FEDERATIVA)$/u,
  codigo_postal: /^(?:CP|CODIGO POSTAL)$/u,
  pais: /^PAIS$/u,
} as const;

/** Call only when readPartyGeneralForm has recognized the holder/form. */
export function readPartyGeneralAddresses(text: string) {
  const rows = text.split(/\r?\n/u).map(row => row.trim()).filter(Boolean).slice(0, 100);
  const addresses: Array<Partial<Record<keyof typeof addressLabels, string>> & { fragmento: string }> = [];
  const start = rows.findIndex(row => /^DATOS GENERALES\s*(?:\([^)]*\))?\s*:?$/u.test(normalized(row)));
  if (start < 0) return addresses;
  const end = rows.findIndex((row, i) => i > start && /^(?:IDENTIFICACION(?: OFICIAL)?\s*(?:\([^)]*\))?\s*:?$|DATOS (?:DEL|DE LA) (?:REPRESENTANTE|APODERAD[OA]|CONYUGE|BENEFICIARI[OA])\b)/u.test(normalized(row)));
  for (let index = start + 1; index < (end < 0 ? rows.length : end); index++) {
    const row = rows[index];
    if (!/^DOMICILIO PARTICULAR(?: EN (?:SU LUGAR DE RESIDENCIA|MEXICO))?\s*(?:\([^)]*\))?\s*:?$/u.test(normalized(row))) continue;
    const data: Partial<Record<keyof typeof addressLabels, string>> = {};
    const literals: string[] = [];
    for (const line of rows.slice(index + 1, Math.min(end < 0 ? rows.length : end, index + 16))) {
      const split = line.indexOf(':');
      if (split <= 0) break;
      const label = normalized(line.slice(0, split).replace(/\s*\([^()]*\)\s*$/u, ''));
      if (/^(?:DOMICILIO|CORREO|CLAVE|NOMBRE DE LA IDENTIFICACION|NUMERO\(S\) DE TELEFONO|TELEFONO)/u.test(label)) break;
      const campo = (Object.keys(addressLabels) as Array<keyof typeof addressLabels>).find(field => addressLabels[field].test(label));
      const value = line.slice(split + 1).trim();
      if (campo && value.length <= 160 && !empty(value) && (campo !== 'codigo_postal' || /^\d{5}$/u.test(value))) {
        if (data[campo] && normalized(data[campo]) !== normalized(value)) { delete data.calle; break; }
        data[campo] = value;
        literals.push(line);
      }
    }
    if (data.calle && (data.numero_exterior || data.codigo_postal || data.localidad)) addresses.push({ ...data, fragmento: literals.join(' · ') });
  }
  return addresses;
}

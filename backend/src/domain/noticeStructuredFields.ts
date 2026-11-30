import { ComplianceH6Error } from './complianceH6';

const arrayLayouts = new Map<string, ReadonlySet<string>>([
  ['DECLARANOT_26_ESCISION', new Set(['sociedades'])],
  ['DECLARANOT_26_FUSION', new Set(['sociedades'])],
  ['PLD_FEP_OTORGAMIENTO_PODER', new Set(['solicitantes', 'poderdantes', 'apoderados'])],
  ['PLD_FEP_CONSTITUCION', new Set(['solicitantes'])],
]);
const objectLayouts = new Map<string, ReadonlySet<string>>([
  ['DECLARANOT_26_FUSION', new Set(['domicilio'])],
  ['DECLARANOT_26_INSCRIPCION', new Set(['domicilio'])],
  ['PLD_FEP_CONSTITUCION', new Set(['constitucion'])],
]);
const plainObject = (value: unknown): value is Record<string, unknown> => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
  && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null);

export function normalizeNoticeStructuredField(layout: string, key: string, type: 'array' | 'object', input: unknown): unknown {
  const permitted = (type === 'array' ? arrayLayouts : objectLayouts).get(layout)?.has(key);
  if (!permitted) throw new ComplianceH6Error('H6_FICHE_STRUCTURED_FIELD_UNSUPPORTED', 'La definición no permite datos estructurados para este campo.', 409, { field: key });
  const invalid = () => new ComplianceH6Error('H6_FICHE_FIELD_TYPE_INVALID', 'La sección contiene valores no válidos o supera el tamaño permitido.', 400, { field: key });
  let value = input;
  if (typeof input === 'string') {
    if (Buffer.byteLength(input) > 32 * 1024) throw invalid();
    try { value = JSON.parse(input); } catch { throw invalid(); }
  }
  if ((type === 'array' && (!Array.isArray(value) || !value.every(plainObject))) || (type === 'object' && !plainObject(value))) throw invalid();
  let bytes = 0;
  let visits = 0;
  function verify(item: unknown, depth: number) {
    if (depth > 5 || ++visits > 2500) throw invalid();
    if (typeof item === 'string') {
      const itemBytes = Buffer.byteLength(item);
      if (itemBytes > 2048 || /[\u0000-\u001f\u007f]/u.test(item)) throw invalid();
      bytes += itemBytes;
    } else if (item === null || typeof item === 'boolean' || (typeof item === 'number' && Number.isFinite(item))) {
      bytes += 12;
    } else if (Array.isArray(item)) {
      if (item.length > 100 || !item.every(plainObject)) throw invalid();
      item.forEach(child => verify(child, depth + 1));
    } else if (plainObject(item)) {
      for (const [name, child] of Object.entries(item)) {
        if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/u.test(name) || /^(?:prototype|constructor)$/u.test(name)) throw invalid();
        bytes += name.length;
        verify(child, depth + 1);
      }
    } else throw invalid();
    if (bytes > 32 * 1024) throw invalid();
  }
  verify(value, 0);
  return value;
}

import { canonicalExtractedValue, consolidateExtractedFields, isAbsentDocumentValue, type ExtractionField } from './documentExtraction';
import { hasValidIdentifierStructure } from './mexicanIdentity';
import { resolvePartyOption } from './partyEconomicCatalog';
import { mrzCheckDigit, readInePrintedValidity } from './machineReadableIdentity';

export type PartySource = 'INE' | 'PASSPORT' | 'CURP' | 'CSF' | 'BIRTH' | 'MARRIAGE' | 'ADDRESS' | 'GENERAL' | 'CORPORATE_DEED';
type SourceDocument = { documentoId: string; tipoDocumento?: string; nombreOriginal: string; clasificacionAutomatica?: boolean };
export const normalizeDocumentText = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toUpperCase().replace(/[^A-Z0-9]+/g, ' ').trim();
export function partySource(label: string): PartySource | undefined {
  const text = normalizeDocumentText(label);
  if (/\b(ACTA CONSTITUTIVA|CONSTITUTIVA|CONSTITUCION DE SOCIEDAD|REFORMA(?: DE)? ESTATUTOS|REFORMA ESTATUTARIA|PROTOCOLIZACION|ESCRITURA CONSTITUTIVA)\b/.test(text)) return 'CORPORATE_DEED';
  if (/\b(PASAPORTE|PASSPORT)\b/.test(text)) return 'PASSPORT';
  if (/\b(INE|IFE|CREDENCIAL (?:PARA VOTAR|DE ELECTOR))\b/.test(text)) return 'INE';
  if (/\b(CSF|CONSTANCIA (?:FISCAL|(?:DE )?SITUACION FISCAL)|CEDULA DE IDENTIFICACION FISCAL)\b/.test(text)) return 'CSF';
  if (/\b(ACTA (?:DE )?NACIMIENTO|NACIMIENTO|BIRTH CERTIFICATE)\b/.test(text)) return 'BIRTH';
  if (/\b(ACTA (?:DE )?MATRIMONIO|MATRIMONIO)\b/.test(text)) return 'MARRIAGE';
  if (/\b(CURP|CLAVE UNICA DE REGISTRO DE POBLACION)\b/.test(text)) return 'CURP';
  if (/\b(CD|COMPROBANTE (?:DE )?DOMICILIO|CFE|RECIBO (?:DE )?(?:LUZ|AGUA|INTERNET|GAS))\b/.test(text)) return 'ADDRESS';
  if (/\b(GENERALES|FICHA (?:NOTARIAL|DE DATOS)|ANEXO 3|DECLARACION DE DATOS)\b/.test(text)) return 'GENERAL';
}

/** Treat the default upload category as a hint, not proof of document type.
 * This only routes supplemental readers; their results still need evidence. */
export function partySupplementalReaderKind(declared: string, filename: string): string {
  if (declared === 'INE') return 'IDENTIFICACION';
  if (declared !== 'OTRO' && declared !== 'OTROS' && declared !== 'IDENTIFICACION') return declared;
  const source = partySource(filename);
  if (source === 'PASSPORT') return 'PASAPORTE';
  if (source === 'CSF') return 'CONSTANCIA_FISCAL';
  if (source === 'CURP') return 'CURP';
  if (source === 'INE') return 'IDENTIFICACION';
  return source || declared === 'OTROS' ? 'OTRO' : declared;
}

/** Read the labelled date in the registrant section only. The printed
 * form often puts the label on the row below its value. */
export function readBirthCertificateDate(text: string) {
  const rows = text.normalize('NFD').replace(/\p{M}/gu, '').toUpperCase().split(/\r?\n/).map(row => row.trim()).filter(Boolean);
  const start = rows.findIndex(row => /\bDATOS DE LA PERSONA REGISTRADA\b/.test(row));
  if (start < 0 || !rows.slice(0, start).some(row => /\bACTA DE NACIMIENTO\b/.test(row))) return;
  const end = rows.findIndex((row, i) => i > start && /\b(?:DATOS DE FILIACION|DATOS DE LOS PADRES|CERTIFICACION|ANOTACIONES MARGINALES)\b/.test(row));
  const section = rows.slice(start + 1, end < 0 ? start + 13 : Math.min(end, start + 13));
  const labels = section.flatMap((row, i) => /\bFECHA DE NACIMIENTO\b/.test(row) ? [i] : []);
  if (labels.length !== 1) return;
  const around = section.slice(Math.max(0, labels[0] - 1), labels[0] + 2).join(' ');
  if (/\bFECHA DE (?:REGISTRO|CERTIFICACION|EXPEDICION)\b/.test(around)) return;
  const literals = [...new Set(around.match(/\b\d{1,2}([/.-])\d{1,2}\1(?:18|19|20)\d{2}\b/g) || [])];
  if (literals.length !== 1) return;
  const value = canonicalExtractedValue('fecha_nacimiento', literals[0]);
  return /^\d{4}-\d{2}-\d{2}$/.test(value) ? { value, fragmento: `Datos de la persona registrada · Fecha de nacimiento: ${literals[0]}` } : undefined;
}

/** Recover the three labelled columns in the registrant section only. A
 * collapsed single name line is never split by counting words. */
export function readBirthCertificateName(text: string) {
  const rows = text.split(/\r?\n/).map(row => row.trim()).filter(Boolean);
  const header = rows.findIndex(row => /\bDATOS DE LA PERSONA REGISTRADA\b/.test(normalizeDocumentText(row)));
  if (header < 0 || !rows.slice(0, header).some(row => /\bACTA DE NACIMIENTO\b/.test(normalizeDocumentText(row)))) return;
  const after = rows.slice(header + 1, header + 8);
  const labelIndex = after.findIndex(row => /\bNOMBRES?\s+S?\s*PRIMER APELLIDO\s+SEGUNDO APELLIDO\b/.test(normalizeDocumentText(row)));
  if (labelIndex < 1 || after.slice(0, labelIndex).some(row => /\bFILIACION\b/.test(normalizeDocumentText(row)))) return;
  const values = after[labelIndex - 1].split(/\t+| {3,}/).map(part => part.trim())
    .filter(part => /^[\p{L}\p{M}]{2,}(?:[ '\u2019-][\p{L}\p{M}]+)*$/u.test(part));
  if (values.length !== 3) return;
  const [nombre, apellido_paterno, apellido_materno] = values;
  return { nombre, apellido_paterno, apellido_materno };
}

type Sources = Map<string, { kind: PartySource; name: string; explicitAddress?: boolean }>;
export function partyDocumentSources(documents: SourceDocument[], readings: Array<{ documento_id?: string; tipo_documental?: string }> = []): Sources {
  const sources: Sources = new Map();
  for (const doc of documents) {
    const kind = partySource(doc.tipoDocumento || '') || partySource(doc.nombreOriginal);
    if (kind) sources.set(doc.documentoId, { kind, name: doc.nombreOriginal,
      ...(partySource(doc.tipoDocumento || '') === 'ADDRESS' && !doc.clasificacionAutomatica ? { explicitAddress: true } : {}) });
  }
  const recognized = new Map<string, Set<PartySource>>();
  for (const reading of readings) {
    if (!reading.documento_id || !reading.tipo_documental) continue;
    const kind = partySource(reading.tipo_documental);
    if (!kind) continue;
    const kinds = recognized.get(reading.documento_id) || new Set<PartySource>();
    kinds.add(kind); recognized.set(reading.documento_id,kinds);
  }
  for (const [id,kinds] of recognized) {
    const root = documents.find(doc => doc.documentoId === id || id.startsWith(`${doc.documentoId}:`));
    if (!root) continue;
    // A filename is not a classification. Give consistent content priority;
    // never rank conflicting source types by their position in the batch.
    if (id === root.documentoId && partySource(root.tipoDocumento || '') && !root.clasificacionAutomatica) continue;
    if (kinds.size !== 1) { sources.delete(id); continue; }
    sources.set(id, {kind:[...kinds][0],name:id === root.documentoId ? root.nombreOriginal : `${root.nombreOriginal} · ${id.slice(root.documentoId.length+1)}`});
  }
  return sources;
}

const identity: PartySource[] = ['INE', 'PASSPORT'];
const nameKeys = ['nombre', 'apellido_paterno', 'apellido_materno'];
const names: PartySource[][] = [identity, ['CURP'], ['CSF'], ['BIRTH'], ['GENERAL']];
const rules: Record<string, PartySource[][]> = {
  rfc: [['CSF'], ['GENERAL']], curp: [['CURP'], ['CSF'], ['INE'], ['BIRTH'], ['GENERAL']],
  fecha_nacimiento: [['BIRTH'], ['INE'], ['CSF', 'CURP'], ['GENERAL']], lugar_nacimiento: [['BIRTH'], ['GENERAL']],
  pais_nacimiento: [['BIRTH'], ['GENERAL'], identity], sexo: [['INE']],
  estado_civil: [['MARRIAGE'], ['GENERAL']], regimen_matrimonial: [['MARRIAGE']],
  escolaridad: [['GENERAL']], ocupacion: [['GENERAL']], telefono: [['GENERAL']], correo: [['GENERAL']],
  actividad_economica: [['CSF'], ['GENERAL']], giro: [['CSF'], ['GENERAL']],
  tipo_identificacion: [identity], folio_identificacion: [identity], pais_emisor: [identity], autoridad_emisora: [identity],
  fecha_expedicion_identificacion: [identity], fecha_vencimiento_identificacion: [identity],
};

const compareName = (name: string) => name.trim().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').toUpperCase();
const accepted = (field: ExtractionField) => !isAbsentDocumentValue(field.valor) && field.confianza !== 'LECTURA_DEFICIENTE';
const fieldAliases: Record<string, string> = { correo_electronico: 'correo', email: 'correo', celular: 'telefono' };

export function consolidatePartyDocuments(fields: ExtractionField[], sources: Sources, personType: 'FISICA' | 'MORAL' = 'FISICA', preferredIdentityId?: string) {
  let input = fields.filter(accepted).filter(({ campo }) => !['pep_estado', 'aliases'].includes(campo) &&
    !/^dom(?:icilio)?_(?:particular|fiscal|social)(?:_|$)/.test(campo)).map(field => ({ ...field, campo: fieldAliases[field.campo] || field.campo, fuente: sources.get(field.documento_id || '')?.name || field.fuente }));
  const byId = (field: ExtractionField) => sources.get(field.documento_id || '')?.kind;
  const excludedDocumentIds: string[] = [];
  const reviewWarnings: string[] = [];
  input = input.flatMap(field => {
    if(field.campo==='admision_extranjeros'){
      const citation=normalizeDocumentText(field.fragmento||'');
      const negative=/\b(EXCLUSION DE EXTRANJEROS|NO (?:SE )?ADMIT(?:E|EN|IRA|IRAN) EXTRANJEROS|SIN ADMISION DE EXTRANJEROS)\b/.test(citation);
      const positive=!negative && /\b(ADMISION DE EXTRANJEROS|(?:SE )?ADMIT(?:E|EN|IRA|IRAN) EXTRANJEROS)\b/.test(citation);
      if(personType==='MORAL' && byId(field)==='CORPORATE_DEED' && (field.pagina||0)>0 && ((negative && field.valor==='SIN_ADMISION') || (positive && field.valor==='CON_ADMISION')))return [field];
      reviewWarnings.push('Admisión de extranjeros pendiente: revisa la cláusula literal y su página en los estatutos vigentes.');return [];
    }
    if (field.campo !== 'actividad_economica' && field.campo !== 'giro') return [field];
    const option = resolvePartyOption(field.campo,field.valor);
    if (option) return [{...field,valor:option,fragmento:field.fragmento || field.valor}];
    reviewWarnings.push(`${field.fuente || 'Documento'}: «${field.valor}» no identifica una opción única de ${field.campo === 'giro' ? 'giro' : 'actividad económica'}. Selecciona la clave correspondiente.`);
    return [];
  });
  const ambiguousPassport = input.filter(field => field.campo === 'folio_identificacion' && field.verificacion_local === 'MRZ_TD3_AMBIGUO');
  input = input.filter(field => field.verificacion_local !== 'MRZ_TD3_AMBIGUO');
  if (personType === 'MORAL') {
    // Corporate addresses are resolved from structured evidence below, not
    // from free-text fields that could belong to a representative.
    const physicalRfc = (field: ExtractionField) => field.campo === 'rfc' && normalizeDocumentText(field.valor).replace(/ /g, '').length === 13;
    const physicalIds = new Set(input.filter(field => physicalRfc(field) && byId(field) === 'CSF' && field.documento_id).map(field => field.documento_id!));
    for (const [id, source] of sources) if (['INE', 'PASSPORT', 'CURP', 'BIRTH', 'MARRIAGE'].includes(source.kind)) physicalIds.add(id);
    excludedDocumentIds.push(...physicalIds);
    const personalFields = new Set(['nombre', 'apellido_paterno', 'apellido_materno', 'nombre_completo', 'curp', 'sexo', 'escolaridad', 'ocupacion', 'estado_civil', 'regimen_matrimonial']);
    const corporate = input.filter(field => !physicalIds.has(field.documento_id || '') && !physicalRfc(field) && !personalFields.has(field.campo)
      && !/^dom(?:icilio)?_(?:particular|fiscal|social)(?:_|$)|^fecha_nacimiento$|^lugar_nacimiento$|^pais_nacimiento$|identificacion$/.test(field.campo));
    return { ...consolidateExtractedFields(corporate), excludedDocumentIds, reviewWarnings };
  }
  input = input.map(field => {
    if (field.campo === 'sexo' && byId(field) === 'INE' && /^SEXO\s+(?:M|H)$/.test(normalizeDocumentText(field.fragmento || ''))) {
      if (field.valor.trim().toUpperCase() === 'M') return { ...field, valor: 'FEMENINO' };
      if (field.valor.trim().toUpperCase() === 'H') return { ...field, valor: 'MASCULINO' };
    }
    if (byId(field) !== 'INE' || field.campo !== 'fecha_vencimiento_identificacion' || !/^(?:19|20)\d{2}$/.test(field.valor.trim()) || !/\b(?:VIGENCIA|VENCIMIENTO)\b/.test(normalizeDocumentText(field.fragmento || '')) || !field.fragmento?.includes(field.valor.trim())) return field;
    const year = field.valor.trim(); // The extractor emits a bare year only for the labelled field.
    const fragmento = `${field.fragmento || year} · Convención PRAVIA: 31 de diciembre del año de vencimiento.`;
    return { ...field, valor: `${year}-12-31`, fragmento };
  });
  // A visual reader may return only the validity range. Complete the user's
  // explicit INE date convention from that labelled evidence, not from the
  // registration year or from a passport's MRZ.
  for (const [id, source] of sources) {
    if (source.kind !== 'INE') continue;
    const own = input.filter(field => field.documento_id === id);
    const labelled = own.map(field => ({ field, validity: readInePrintedValidity(field.fragmento || '') })).filter(row => row.validity);
    const intervals = new Set(labelled.map(row => `${row.validity!.startYear}-${row.validity!.year}`));
    const dateKeys = ['fecha_expedicion_identificacion', 'fecha_vencimiento_identificacion'];
    if (intervals.size > 1) {
      input = input.filter(field => field.documento_id !== id || !dateKeys.includes(field.campo));
      reviewWarnings.push(`${source.name}: se leyeron intervalos de vigencia distintos. Revisa las fechas de la INE en el original.`);
      continue;
    }
    if (intervals.size !== 1) continue;
    const evidence = labelled[0];
    const conventionalDates = [
      ['fecha_vencimiento_identificacion', `${evidence.validity!.year}-12-31`],
    ];
    const fullDate = (field: ExtractionField) => {
      const iso = canonicalExtractedValue(field.campo, field.valor);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return undefined;
      const date = new Date(`${iso}T00:00:00Z`);
      return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === iso ? iso : undefined;
    };
    const mismatchedYear = conventionalDates.some(([campo, valor]) => own.some(field => {
      const date = field.campo === campo ? fullDate(field) : undefined;
      return date && date.slice(0, 4) !== valor.slice(0, 4);
    }));
    const inconsistentIssue = own.some(field => field.campo === 'fecha_expedicion_identificacion'
      && /\b(?:EMISION|EXPEDICION)\b/.test(normalizeDocumentText(field.fragmento || ''))
      && /^(?:19|20)\d{2}(?:$|-)/.test(field.valor) && field.valor.slice(0, 4) !== evidence.validity!.startYear);
    if (mismatchedYear || inconsistentIssue) {
      input = input.filter(field => field.documento_id !== id || !dateKeys.includes(field.campo));
      reviewWarnings.push(`${source.name}: una fecha no coincide con los años de vigencia. Verifica las fechas de la INE en el original.`);
      continue;
    }
    for (const [campo, valor] of conventionalDates) {
      if (own.some(field => field.campo === campo && fullDate(field))) continue;
      input = input.filter(field => field.documento_id !== id || field.campo !== campo);
      input.push({ ...evidence.field, campo, valor,
        fragmento: `${evidence.validity!.fragmento} · Convención PRAVIA: 31 de diciembre del año final.` });
    }
  }
  // Discard both bare years and previously cached/provider-inferred Jan 1 dates.
  // A full issue date must be present in the cited evidence, not just its year.
  input = input.filter(field => {
    if (byId(field) !== 'INE' || field.campo !== 'fecha_expedicion_identificacion') return true;
    const dates = field.fragmento?.match(/\b(?:\d{4}-\d{2}-\d{2}|\d{1,2}[./-]\d{1,2}[./-]\d{4}|\d{1,2} (?:de )?\p{L}+ (?:de )?\d{4})\b/giu) || [];
    return dates.some(date => canonicalExtractedValue(field.campo,date) === canonicalExtractedValue(field.campo,field.valor));
  });
  const candidates = [...sources.keys()].flatMap(id => {
    const own = input.filter(field => field.documento_id === id && nameKeys.includes(field.campo));
    if (!own.some(field => field.campo === 'nombre')) return [];
    const parts = nameKeys.map(key => [...new Set(own.filter(field => field.campo === key).map(field => compareName(field.valor)))]);
    const rank = names.findIndex(tier => tier.includes(sources.get(id)!.kind));
    return rank < 0 ? [] : [{ id, own, rank, key: parts.flat().join(' '), unambiguous: parts.every(part => part.length <= 1), literal: nameKeys.map(key => own.find(field => field.campo === key)?.valor.trim()).filter(Boolean).join(' ') }];
  }).sort((a, b) => a.rank - b.rank);
  const top = candidates.filter(candidate => candidate.rank === candidates[0]?.rank);
  const differentIdentity = new Set(top.map(item => item.key)).size > 1 || top.some(item => !item.unambiguous);
  const curps = input.filter(field => field.campo === 'curp' && byId(field) && rules.curp.some(tier => tier.includes(byId(field)!)));
  const curpValue = (field: ExtractionField) => canonicalExtractedValue('curp', field.valor);
  const clearCurps = curps.filter(field => field.confianza === 'LECTURA_CLARA' && hasValidIdentifierStructure('curp', curpValue(field)));
  const independentlyVerified = clearCurps.filter(field => byId(field) === 'CURP');
  const trustedCurp = new Set(independentlyVerified.map(curpValue)).size === 1 ? curpValue(independentlyVerified[0]) : undefined;
  const differentCurps = new Set((trustedCurp ? clearCurps : curps).map(curpValue)).size > 1;
  if (trustedCurp && !differentCurps) {
    const doubtful = curps.filter(field => !clearCurps.includes(field) && curpValue(field) !== trustedCurp);
    const anchorSource = top.length && !differentIdentity ? top[0] : undefined;
    for (const field of doubtful) {
      const id = field.documento_id!;
      const candidate = candidates.find(name => name.id === id);
      const clearlyRead = (parts: ExtractionField[]) => [...new Set(parts.map(part => part.campo))].every(key => parts.some(part => part.campo === key && part.confianza === 'LECTURA_CLARA'));
      // A matching supplemental OCR reading with lower confidence cannot erase
      // an independently clear reading of the same name part.
      const clearAnchor = anchorSource?.unambiguous && clearlyRead(anchorSource.own);
      const linked = clearAnchor && candidate && candidate.id !== anchorSource.id && candidate.key === anchorSource.key && candidate.unambiguous;
      // A labelled RFC in the fiscal document can link it without relying
      // on that same OCR's weak CURP, but only if independently confirmed by
      // a generales form already tied to the same complete, clear name.
      const fiscalRfcs = input.filter(item => item.campo === 'rfc' && item.documento_id === id && hasValidIdentifierStructure('rfc', canonicalExtractedValue('rfc',item.valor))).map(item => canonicalExtractedValue('rfc',item.valor));
      const linkedByRfc = Boolean(byId(field) === 'CSF' && clearAnchor && new Set(fiscalRfcs).size === 1 &&
        candidates.some(name => name.id !== id && sources.get(name.id)?.kind === 'GENERAL' && name.key === anchorSource.key && name.unambiguous && clearlyRead(name.own) &&
          input.some(item => item.campo === 'rfc' && item.documento_id === name.id && item.confianza === 'LECTURA_CLARA' && canonicalExtractedValue('rfc',item.valor) === fiscalRfcs[0])));
      const matchingCurpSameSource = clearCurps.some(clear => clear.documento_id === id && curpValue(clear) === trustedCurp);
      if (!linked && !linkedByRfc && !matchingCurpSameSource && !excludedDocumentIds.includes(id)) excludedDocumentIds.push(id);
      reviewWarnings.push(`${field.fuente || 'Documento'}: una lectura dudosa de CURP no coincide con la constancia CURP. ${linked || linkedByRfc || matchingCurpSameSource ? 'Se conservan los demás datos del documento cotejado.' : 'No se usaron los datos de esa fuente sin corroborar su titular.'}`);
    }
    input = input.filter(field => !doubtful.includes(field) && !excludedDocumentIds.includes(field.documento_id || ''));
  }
  const selectedName = !differentIdentity ? candidates.find(candidate => !excludedDocumentIds.includes(candidate.id)) : undefined;
  const birthReads = input.filter(field => field.verificacion_local === 'BIRTH_DATE_LABEL');
  if (birthReads.length) {
    const dateOf = (field: ExtractionField) => canonicalExtractedValue('fecha_nacimiento', field.valor);
    input = input.filter(field => {
      if (field.verificacion_local !== 'BIRTH_DATE_LABEL') return true;
      const birth = candidates.find(name => name.id === field.documento_id && name.unambiguous && name.own.every(part => part.confianza === 'LECTURA_CLARA'));
      const corroborated = Boolean(birth && selectedName && birth.key === selectedName.key && input.some(other => other.campo === 'fecha_nacimiento' && other.documento_id !== field.documento_id && byId(other) && rules.fecha_nacimiento.some(tier => tier.includes(byId(other)!)) && other.confianza === 'LECTURA_CLARA' && dateOf(other) === dateOf(field)));
      if (!corroborated) reviewWarnings.push(`${field.fuente || 'Acta de nacimiento'}: la fecha leída por OCR requiere cotejo en el original.`);
      return corroborated;
    });
  }
  const expectedIdentification = (kind?: PartySource) => kind === 'INE' ? 'INE' : kind === 'PASSPORT' ? 'PASAPORTE' : undefined;
  const clearIdentityType = (field: ExtractionField) => {
    const expected = expectedIdentification(byId(field));
    return expected && field.campo === 'tipo_identificacion' && field.confianza === 'LECTURA_CLARA' && canonicalExtractedValue(field.campo, field.valor) === expected;
  };
  const identityIds = [...new Set(input.filter(clearIdentityType).map(field => field.documento_id!).filter(id => !excludedDocumentIds.includes(id)))];
  const chosenIdentification = preferredIdentityId || (selectedName && identity.includes(sources.get(selectedName.id)!.kind) ? selectedName.id : identityIds.length === 1 ? identityIds[0] : undefined);
  if (chosenIdentification && !input.some(field => field.documento_id === chosenIdentification && field.campo === 'autoridad_emisora')) {
    const kind = sources.get(chosenIdentification)?.kind;
    const own = input.filter(field => field.documento_id === chosenIdentification);
    const type = new Set(own.filter(field => field.campo === 'tipo_identificacion').map(field => canonicalExtractedValue(field.campo, field.valor))).size === 1
      ? own.find(clearIdentityType) : undefined;
    const countryKey = (value: string) => {
      const clean = normalizeDocumentText(value);
      return /^(?:MEX|MEXICO|ESTADOS UNIDOS MEXICANOS)$/.test(clean) ? 'MEXICO' : clean;
    };
    const countries = own.filter(field => field.campo === 'pais_emisor');
    const country = new Set(countries.map(field => countryKey(field.valor))).size === 1
      ? countries.find(field => field.confianza === 'LECTURA_CLARA') : undefined;
    // A three-letter foreign MRZ code by itself is not a country name for the form.
    const recognizedCountryName = country && (countryKey(country.valor) === 'MEXICO' || /^(?=.*[A-Z])[A-Z ]{4,}$/.test(countryKey(country.valor)));
    const issuer = kind === 'INE' && type ? 'Instituto Nacional Electoral'
      : kind === 'PASSPORT' && type && country && recognizedCountryName ? (countryKey(country.valor) === 'MEXICO' ? 'Secretaría de Relaciones Exteriores' : `Gobierno de ${country.valor.trim()}`) : undefined;
    if (issuer && type) input.push({ ...(kind === 'PASSPORT' && country ? country : type), campo: 'autoridad_emisora', valor: issuer, confianza: 'LECTURA_DUDOSA', fragmento: 'Regla PRAVIA de autoridad: sugerencia por tipo de identificación y país emisor; no es transcripción.' });
  }
  const primaryTokens = new Set((top[0]?.key || '').split(' ').filter(token => token.length > 2 && !['DEL', 'LOS', 'LAS'].includes(token)));
  const unlinked = primaryTokens.size > 1 ? candidates.filter(candidate => candidate !== top[0] && candidate.own.every(field => field.confianza === 'LECTURA_CLARA') && !candidate.key.split(' ').some(token => primaryTokens.has(token))) : [];
  const risk = differentCurps || differentIdentity || unlinked.length > 0;
  if (!risk) for (const mrzReading of ambiguousPassport) {
    if (byId(mrzReading) !== 'PASSPORT') continue;
    const passportName = candidates.find(name => name.id === mrzReading.documento_id && name.unambiguous && name.own.every(part => part.confianza === 'LECTURA_CLARA'));
    const matching = input.filter(field => field.campo === 'folio_identificacion' && field.confianza === 'LECTURA_CLARA' &&
      (field.documento_id === mrzReading.documento_id || (passportName && byId(field) === 'GENERAL' &&
        candidates.some(name => name.id === field.documento_id && name.key === passportName.key && name.unambiguous && name.own.every(part => part.confianza === 'LECTURA_CLARA')) &&
        input.some(type => type.documento_id === field.documento_id && type.campo === 'tipo_identificacion' && canonicalExtractedValue(type.campo, type.valor) === 'PASAPORTE'))));
    const values = [...new Set(matching.map(field => field.valor.trim().toUpperCase()).filter(value => /^[A-Z]\d{8}$/.test(value) && value.slice(1) === mrzReading.valor && String(mrzCheckDigit(value)) === mrzReading.mrz_control))];
    if (values.length === 1) {
      const corroboration = matching.find(field => field.valor.trim().toUpperCase() === values[0]);
      input.push({ ...mrzReading, valor: values[0], confianza: 'LECTURA_CLARA', verificacion_local: 'MRZ_TD3',
        fragmento: `Folio cotejado mediante la zona de lectura mecánica y el número de pasaporte leído en ${corroboration?.fuente || 'el documento corroborante'}.` });
    } else {
      input = input.filter(field => field.campo !== 'folio_identificacion' || field.documento_id !== mrzReading.documento_id || field.verificacion_local === 'MRZ_TD3');
      reviewWarnings.push(`${mrzReading.fuente || 'Pasaporte'}: el primer carácter del folio no pudo corroborarse. Revisa sólo el folio en el original.`);
    }
  }
  const mrz = input.filter(field => field.campo === 'folio_identificacion' && byId(field) === 'PASSPORT' && field.verificacion_local === 'MRZ_TD3');
  const secondaryNames = selectedName && !risk && sources.get(selectedName.id)?.kind === 'PASSPORT'
    && selectedName.own.every(field => field.confianza === 'LECTURA_CLARA') && !selectedName.own.some(field => field.campo === 'apellido_materno')
    ? candidates.filter(candidate => candidate.id !== selectedName.id && candidate.unambiguous && !excludedDocumentIds.includes(candidate.id) && candidate.own.every(field => field.confianza === 'LECTURA_CLARA') && ['INE', 'CURP', 'CSF', 'BIRTH'].includes(sources.get(candidate.id)!.kind)
      && candidate.key.startsWith(`${selectedName.key} `) && ['nombre', 'apellido_paterno'].every(key => {
        const primary = selectedName.own.find(field => field.campo === key);
        return primary && candidate.own.some(field => field.campo === key && compareName(field.valor) === compareName(primary.valor));
      })).flatMap(candidate => candidate.own.filter(field => field.campo === 'apellido_materno')) : [];
  // Do not treat a verified full spelling as an alias just because one source
  // omitted a surname. Demand matching official sources of different types.
  const corroboratedSurname = new Set(secondaryNames.map(field => byId(field))).size >= 2
    && new Set(secondaryNames.map(field => compareName(field.valor))).size === 1 ? secondaryNames[0] : undefined;
  const picked = input.filter(field => {
    if (nameKeys.includes(field.campo)) return field === corroboratedSurname || Boolean(selectedName ? field.documento_id === selectedName.id : top.some(item => item.id === field.documento_id));
    const tiers = rules[field.campo];
    if (!tiers) return true;
    const kind = byId(field);
    return Boolean(kind && tiers.some(tier => tier.includes(kind)) && (!chosenIdentification || !tiers[0].every(type => identity.includes(type)) || field.documento_id === chosenIdentification));
  }).filter(field => {
    if (field.campo !== 'folio_identificacion' || field.confianza === 'LECTURA_CLARA' || field.verificacion_local || byId(field) !== 'PASSPORT') return true;
    const checked = mrz.filter(verified => verified.documento_id === field.documento_id);
    return new Set(checked.map(verified => verified.valor)).size !== 1 || field.valor === checked[0].valor;
  });
  const ranked = picked.filter(field => {
    const tiers = rules[field.campo];
    if (!tiers || risk) return true;
    const rank = tiers.findIndex(tier => tier.includes(byId(field)!));
    return !picked.some(other => other.campo === field.campo && tiers.findIndex(tier => tier.includes(byId(other)!)) < rank);
  });
  const result = consolidateExtractedFields(ranked, { reconcileNames: false });
  if (risk) {
    // Never autocomplete a mixed identity. Review the original documents as whole names.
    for (const key of Object.keys(result.values)) delete result.values[key];
    const alternativas = [...new Set([...top, ...unlinked])].map(({ own, literal }) => ({ ...own[0], documento_id: own[0].documento_id!, fuente: own[0].fuente!, valor: literal }));
    const motivo = 'Las fuentes no permiten vincular inequívocamente los datos con una sola persona. Revisa las identidades antes de llenar la ficha.';
    result.conflicts.push({ campo: 'nombre_completo', alternativas, motivo });
    result.proposals.nombre_completo = { estado: 'EN_CONFLICTO', alternativas, nota: motivo };
    result.needsEscalation = true;
  } else if (selectedName) {
    const seen = new Set([selectedName.key, ...(corroboratedSurname ? [`${selectedName.key} ${compareName(corroboratedSurname.valor)}`] : [])]);
    const incompletePrimary = !selectedName.own.some(field => field.campo === 'apellido_materno');
    const aliases = candidates.filter(item => {
      if (excludedDocumentIds.includes(item.id) || !item.unambiguous || !item.own.every(field => field.confianza === 'LECTURA_CLARA') || seen.has(item.key)) return false;
      if (incompletePrimary && item.key.startsWith(`${selectedName.key} `) && ['nombre', 'apellido_paterno'].every(key => {
        const primary = selectedName.own.find(field => field.campo === key);
        return primary && item.own.some(field => field.campo === key && compareName(field.valor) === compareName(primary.valor));
      })) {
        // A missing component is not a second legal identity. Do not invent its
        // segmentation; keep its documentary evidence for human review.
        reviewWarnings.push(`${sources.get(item.id)?.name || 'Documento'}: el nombre incluye un apellido que no se obtuvo de la identificación principal. Coteja el apellido pendiente; no se registró como alias.`);
        return false;
      }
      seen.add(item.key); return true;
    });
    if (aliases.length) {
      const alternatives = aliases.map(({ own, literal }) => ({ ...own[0], valor: literal }));
      result.values.aliases = aliases.map(item => item.literal).join(', ');
      result.proposals.aliases = { ...alternatives[0], valor: result.values.aliases, fuentes: alternatives, estado: 'PENDIENTE_CONFIRMACION', nota: 'Variantes documentales del nombre; verifica que correspondan a la misma persona.' };
    }
  }
  return { ...result, excludedDocumentIds, reviewWarnings: [...new Set(reviewWarnings)] };
}

type Address = { documento_id?: string; tipo_sugerido: string; fuente: string; titular_confirmado?: boolean; titular_literal?: string; calle?: string; numero_exterior?: string; numero_interior?: string; colonia?: string; codigo_postal?: string; municipio?: string; ciudad?: string; localidad?: string; estado?: string; pais?: string; pagina?: number; fragmento?: string; confianza?: ExtractionField['confianza'] };
const addressFields = { calle: 'calle', numero_exterior: 'exterior', numero_interior: 'interior', colonia: 'colonia', codigo_postal: 'codigo_postal', municipio: 'municipio', localidad: 'localidad', estado: 'estado', pais: 'pais' } as const;
export const documentedPartyName = (values: Record<string, string>) => nameKeys.map(key => values[key]).filter(Boolean).join(' ');
export const CSF_RESIDENTIAL_SOURCE = 'CSF (domicilio fiscal)';
const csfResidentialNote = 'Sugerencia PRAVIA: domicilio fiscal de la CSF propuesto como particular; confirma que corresponda.';

export function resolvePartyAddresses(addresses: Address[], sources: Sources, preventMerge: boolean, fiscalFileUnavailable = false, holderName = '', personType: 'FISICA' | 'MORAL' = 'FISICA'): { fields: ExtractionField[]; observations: string[] } {
  if (preventMerge) return { fields: [], observations: [] };
  const eligible = addresses.flatMap(address => {
    const source = sources.get(address.documento_id || '');
    if (!source || address.confianza === 'LECTURA_DEFICIENTE' || isAbsentDocumentValue(address.calle)) return [];
    return [{ ...address, localidad: address.localidad || address.ciudad, kind: source.kind, fuente: source.name, explicitAddress: source.explicitAddress }];
  });
  const nameParts = (value: string) => normalizeDocumentText(value).split(' ').filter(Boolean).sort().join(' ');
  const documentedHolder = nameParts(holderName);
  const firstUnambiguous = (items: typeof eligible) => new Set(items.map(item => Object.keys(addressFields).map(key => compareName(item[key as keyof typeof addressFields] || '')).join('|'))).size === 1 ? items[0] : undefined;
  const noKnownHolderMismatch = (item: (typeof eligible)[number]) =>
    !documentedHolder || !item.titular_literal || nameParts(item.titular_literal) === documentedHolder;
  const fiscalAddresses = eligible.filter(item => item.kind === 'CSF' && item.tipo_sugerido === 'FISCAL'
    && noKnownHolderMismatch(item));
  type AddressKey = keyof typeof addressFields;
  const keys = Object.keys(addressFields) as AddressKey[];
  const fiscalEvidence = new Map<AddressKey, (typeof eligible)[number]>();
  // Two readings of the exact same CSF can fill complementary components.
  // Require the same street, exterior and postal code across all of them;
  // never assemble an address out of separate documents or conflicting values.
  const sharedCore = (['calle', 'numero_exterior', 'codigo_postal'] as const).every(key =>
    fiscalAddresses.every(item => Boolean(item[key]) && compareName(item[key]!) === compareName(fiscalAddresses[0][key]!)));
  const sameFile = Boolean(fiscalAddresses[0]?.documento_id) && fiscalAddresses.every(item => item.documento_id === fiscalAddresses[0].documento_id);
  const compatible = keys.every(key => new Set(fiscalAddresses.flatMap(item => item[key] ? [compareName(item[key]!)] : [])).size <= 1);
  let fiscal = firstUnambiguous(fiscalAddresses);
  if (!fiscal && sameFile && compatible && sharedCore) {
    const merged = { ...fiscalAddresses[0] };
    for (const key of keys) {
      const evidence = fiscalAddresses.find(item => item[key] && item.confianza === 'LECTURA_CLARA') || fiscalAddresses.find(item => item[key]);
      if (evidence) { merged[key] = evidence[key]; fiscalEvidence.set(key, evidence); }
    }
    fiscal = merged;
  }
  const ownerMatches = (item: (typeof eligible)[number]) => item.titular_confirmado === true
    && documentedHolder.includes(' ') && nameParts(item.titular_literal || '') === documentedHolder;
  // An explicit classification is not corroboration of the holder. A
  // corroborated receipt outranks an explicitly classified third-party receipt.
  const proofs = eligible.filter(item => item.kind === 'ADDRESS' && (personType === 'FISICA' || item.tipo_sugerido === 'COMPROBADO' || item.tipo_sugerido === 'SOCIAL'));
  const explicitAddresses = proofs.filter(item => item.explicitAddress && !ownerMatches(item)).map(item =>
    ({ ...item, confianza: 'LECTURA_DUDOSA' as const,
      fragmento: [item.fragmento, 'Comprobante clasificado expresamente como domicilio; titular no corroborado. Confirma su relación con el compareciente.'].filter(Boolean).join(' · ') }));
  const confirmedProofs = proofs.filter(ownerMatches);
  const classifiedAndConfirmed = confirmedProofs.filter(item => item.explicitAddress);
  const generals = eligible.filter(item => item.kind === 'GENERAL' && item.tipo_sugerido !== 'FISCAL');
  const completeIne = eligible.filter(item => item.kind === 'INE' && item.tipo_sugerido !== 'FISCAL' && noKnownHolderMismatch(item) &&
    (['numero_exterior', 'colonia', 'municipio', 'estado'] as const).every(key => !isAbsentDocumentValue(item[key])) &&
    /^\d{5}$/.test(item.codigo_postal?.trim() || ''));
  // Two passes over the same INE can omit locality or interior in one
  // reading. Prefer an actual, more complete reading, never a composite.
  // If a shared component differs, or the sources differ, keep the conflict.
  const matchingIne = completeIne.find(candidate => candidate.documento_id && completeIne.every(other =>
    other.documento_id === candidate.documento_id && keys.every(key => isAbsentDocumentValue(other[key]) ||
      compareName(other[key]!) === compareName(candidate[key] || ''))));
  const groups = personType === 'MORAL'
    ? [classifiedAndConfirmed, confirmedProofs, explicitAddresses, !fiscalFileUnavailable && fiscal && ![...sources.values()].some(item => item.kind === 'ADDRESS') ? [fiscal] : []]
    : [classifiedAndConfirmed, confirmedProofs, explicitAddresses, matchingIne ? [matchingIne] : completeIne, fiscal ? [fiscal] : fiscalAddresses, generals];
  const residential = firstUnambiguous(groups.find(group => group.length) || []);
  const observations = new Set<string>();
  if (personType === 'FISICA' && !residential && completeIne.length > 1 && !confirmedProofs.length && !explicitAddresses.length) {
    observations.add('Las lecturas del domicilio de la INE no coinciden. Coteja el original antes de completar el domicilio particular.');
  }
  const present = (value: string | undefined) => !isAbsentDocumentValue(value);
  const compareAddressPart = (value: string) => normalizeDocumentText(value).replace(/^(?:CALLE|C) /, '').replace(/^NAY$/, 'NAYARIT');
  const summarize = (candidate: NonNullable<typeof residential>) => {
    const names: Record<AddressKey, string> = { calle: 'Calle', numero_exterior: 'Exterior', numero_interior: 'Interior', colonia: 'Colonia',
      codigo_postal: 'CP', municipio: 'Municipio', localidad: 'Localidad', estado: 'Estado', pais: 'País' };
    return keys.filter(key => present(candidate[key])).map(key => `${names[key]}: ${candidate[key]}`).join(', ');
  };
  if (personType === 'FISICA' && residential) {
    for (const general of generals) {
      if (general === residential || !keys.some(key => present(general[key]) && present(residential[key]) &&
        compareAddressPart(general[key]!) !== compareAddressPart(residential[key]!))) continue;
      const source = residential === fiscal ? `${CSF_RESIDENTIAL_SOURCE} · ${residential.fuente}` : residential.fuente;
      observations.add(`Discrepancia de domicilio particular. Propuesto de ${source}: ${summarize(residential)}. En Generales / Anexo 3 (${general.fuente}): ${summarize(general)}. Confirma cuál corresponde antes de guardar.`);
    }
  }
  const fiscalFallback = !fiscalFileUnavailable && ![...sources.values()].some(item => item.kind === 'CSF') && !fiscal;
  const fields: ExtractionField[] = ([[personType === 'MORAL' ? 'social' : 'particular', residential], ['fiscal', fiscal || (personType === 'FISICA' && fiscalFallback ? residential : undefined)]] as const).flatMap(([type, address]) => address ? Object.entries(addressFields).flatMap(([key, suffix]) => {
    const valor = address[key as AddressKey];
    if (!valor || isAbsentDocumentValue(valor)) return [];
    const copied = type === 'fiscal' && !fiscal;
    const evidence = (address === fiscal ? fiscalEvidence.get(key as AddressKey) : undefined) || address;
    const socialFromFiscal = type === 'social' && address === fiscal;
    const particularFromFiscal = type === 'particular' && address === fiscal;
    return [{ campo: `dom_${type}_${suffix}`, valor, documento_id: evidence.documento_id,
      fuente: particularFromFiscal ? CSF_RESIDENTIAL_SOURCE : copied ? `${evidence.fuente} · domicilio particular propuesto por ausencia de CSF` : evidence.fuente,
      confianza: socialFromFiscal || particularFromFiscal ? 'LECTURA_DUDOSA' : evidence.confianza || 'LECTURA_DUDOSA', pagina: evidence.pagina,
      fragmento: particularFromFiscal ? [csfResidentialNote, evidence.fragmento].filter(Boolean).join(' · ')
        : socialFromFiscal ? [evidence.fragmento, 'Sin comprobante separado; confirma que el domicilio fiscal también sea el social.'].filter(Boolean).join(' · ') : evidence.fragmento }];
  }) : []);
  return { fields, observations: [...observations] };
}

export function proposePartyAddresses(...args: Parameters<typeof resolvePartyAddresses>) {
  return resolvePartyAddresses(...args).fields;
}

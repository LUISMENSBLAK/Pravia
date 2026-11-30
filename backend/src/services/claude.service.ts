export interface ExtractedRubro {
  id: string;
  concepto: string;
  nombre_original: string;
  monto: number;
  categoria: string;
}

export interface ExtractionMetadata {
  notaria_detectada?: string;
  notario_titular?: string;
  folio?: string;
  fecha?: string;
}

export interface ExtractionResult {
  rubros: ExtractedRubro[];
  totales: {
    impuestos_derechos: number;
    honorarios: number;
    gastos_terceros: number;
    total_general: number;
  };
  total_notaria: number;
  total_pdf_declarado: number;
  suma_valida: boolean;
  mensaje_validacion: string;
  diferencia_monto: number;
  metadata?: ExtractionMetadata;
  debug?: {
    nombre_archivo: string;
    numero_paginas: number;
    caracteres_extraidos: number;
  };
  error?: string;
}

const SYNONYMS_CATALOG = [
  { concepto: 'Avalúo', category: 'GASTOS_TERCEROS', regex: /\baval[uú]o(?:s)?\b/i },
  { concepto: 'Certificados', category: 'IMPUESTOS_DERECHOS', regex: /certificad|clg|libertad.*gravamen|solvencia/i },
  { concepto: 'Impuesto de Transmisión (ISABI)', category: 'IMPUESTOS_DERECHOS', regex: /isabi|transmisi|traslado.*dominio|impuesto.*municipal/i },
  { concepto: 'Derechos de Registro', category: 'IMPUESTOS_DERECHOS', regex: /derecho.*registro|registro p[uú]blico|rppyc|registral|inscripci/i },
  { concepto: 'Honorarios Notariales', category: 'HONORARIOS', regex: /honorario/i },
  { concepto: 'Gestoría', category: 'GASTOS_TERCEROS', regex: /gestor/i },
  { concepto: 'Misceláneos', category: 'IMPUESTOS_DERECHOS', regex: /miscel|folio|papeler|varios/i },
  { concepto: 'ISR', category: 'IMPUESTOS_DERECHOS', regex: /isr|impuesto.*renta/i },
  { concepto: 'IVA', category: 'IVA_HONORARIOS', regex: /\biva\b|impuesto.*valor.*agregado/i }
];

const BLACKLIST_PATTERNS = [
  /\b(?:tel\.?|tel[eé]fono|celular|whatsapp)\b/i,
  /calle|avenida|av\.|colonia|interior|int\.|c\.?p\.?|c[oó]digo\s+postal/i,
  /cuenta|clabe|banco|bbva|banamex|banorte|santander/i,
  /notar[ií]a\s+p[uú]blica\s+no\.?\s*\d+/i,
  /subtotal|sub-total|sub\s+total|suma\s+parcial/i,
  /atentamente|quedamos\s+a\s+sus\s+[oó]rdenes/i,
  /^\s*(?:folio|fecha|valor(?:es)?\b|base gravable|precio (?:de venta|pactado))\b/i,
  /lic\.|notario\s+titular/i
];

const MONEY = /(?<![\d.,/])(?:(?:MXN|M\s*\.\s*N\.)\s*)?(\$\s*)?(\d{1,3}(?:,\d{3})+(?:\.\d{2})?|\d+(?:\.\d{2})?)(?:\s*(?:MXN|M\s*\.\s*N\.))?\s*$/i;
function readLineAmount(line: string) {
  const match = MONEY.exec(line);
  if (!match || (!match[1] && !/[.,]|MXN|M\s*\.\s*N\./i.test(match[0]))) return;
  if (/(?:^|\s)[−-]\s*$/.test(line.slice(0, match.index)) || /\$\s*[−-]\s*\d/.test(line)) return;
  const name = line.slice(0, match.index).replace(/[\s:|–—-]+$/, '').trim();
  // Do not assign an amount from a row with two currency columns without
  // knowing what each column means, or accept only the suffix of a date.
  if (/\$\s*\d|\b\d{1,2}[/-]\d{1,2}[/-]\d{2,4}\b/.test(name)) return;
  return { name, amount: Number(match[2].replace(/,/g, '')) };
}

export function parseBudgetLines(rawText: string) {
  const lines = rawText.split(/\r?\n/).map(line => line.replace(/\t+/g, ' ').trim()).filter(Boolean);
  const rubros: ExtractedRubro[] = [];
  let totalPdfDeclarado = 0;
  let pendingLabel: string | undefined;
  for (const original of lines) {
    const line = pendingLabel && /^\s*(?:\$|\d)/.test(original) && !readLineAmount(original)?.name ? `${pendingLabel} ${original}` : original;
    pendingLabel = undefined;
    const row = readLineAmount(line);
    if (row && /^(?:gran\s+)?total(?:\s+(?:general|notar[ií]a|del presupuesto|a pagar|cliente))?$/i.test(row.name)) { totalPdfDeclarado = row.amount; continue; }
    if (BLACKLIST_PATTERNS.some(pattern => pattern.test(line)) || /^\s*(?:sub\s*total|total|descuento|anticipo|saldo)\b/i.test(line)) continue;
    if (!row) {
      if (line.length <= 100 && !/\d|\$/.test(line) && SYNONYMS_CATALOG.some(item => item.regex.test(line))) pendingLabel = line;
      continue;
    }
    if (!/[a-záéíóúñ]/i.test(row.name) || !Number.isFinite(row.amount) || row.amount <= 0) continue;
    const category = SYNONYMS_CATALOG.find(item => item.regex.test(row.name))?.category ?? 'PENDIENTE_CLASIFICACION';
    rubros.push({ id: String(rubros.length + 1), concepto: row.name, nombre_original: row.name, monto: row.amount, categoria: category });
  }
  return { rubros, totalPdfDeclarado };
}

export const extractPresupuestoData = async (pdfBuffer: Buffer, filename = 'Documento.pdf'): Promise<ExtractionResult> => {
  let rawText = '';
  let numPages = 1;

  try {
    // 1. Digital text extraction with PDFParse
    const { PDFParse } = require('pdf-parse');
    const instance = new PDFParse({ data: pdfBuffer });
    try {
      const res = await instance.getText();
      rawText = res?.text || '';
      numPages = res?.total || 1;
    } finally {
      await instance.destroy();
    }
    if (!rawText.replace(/--\s*\d+\s+(?:of|de)\s+\d+\s*--/gi, '').trim()) {
      const { readSmallScannedPdf } = await import('./identityDocumentOcr.service');
      const pages = await readSmallScannedPdf(pdfBuffer, 6);
      if (pages.length !== numPages || pages.some(page => !page.text.trim())) throw new Error('El PDF no contiene texto utilizable en todas sus páginas.');
      rawText = pages.map(page => page.text).join('\n-- fin de página --\n');
    }

    const allLines = rawText.split(/[\r\n\t]+/).map(l => l.trim()).filter(Boolean);

    // 2. Extract Metadata separately (Notary, Folio, Date)
    const metadata: ExtractionMetadata = {};
    for (const line of allLines) {
      if (!metadata.notaria_detectada && /notar[ií]a\s+p[uú]blica/i.test(line)) {
        metadata.notaria_detectada = line;
      }
      if (!metadata.notario_titular && /notario\s+titular|lic\./i.test(line)) {
        metadata.notario_titular = line;
      }
      if (!metadata.folio && /folio\s*:/i.test(line)) {
        metadata.folio = line;
      }
      if (!metadata.fecha && /fecha\s*:/i.test(line)) {
        metadata.fecha = line;
      }
    }

    const { rubros, totalPdfDeclarado } = parseBudgetLines(rawText);

    const impDerechos = rubros.filter(c => c.categoria === 'IMPUESTOS_DERECHOS').reduce((s, c) => s + c.monto, 0);
    const honorarios = rubros.filter(c => c.categoria === 'HONORARIOS').reduce((s, c) => s + c.monto, 0);
    const gastosTerceros = rubros.filter(c => c.categoria === 'GASTOS_TERCEROS').reduce((s, c) => s + c.monto, 0);
    const totalGeneral = rubros.reduce((s, c) => s + c.monto, 0);

    // 4. Mathematical Validation
    const diff = totalPdfDeclarado > 0 ? Math.abs(totalGeneral - totalPdfDeclarado) : 0;
    const sumaValida = totalPdfDeclarado > 0 && rubros.length > 0 && diff < 0.05;

    let mensajeValidacion = '';
    if (sumaValida) {
      mensajeValidacion = '✓ Extracción validada matemáticamente con éxito';
    } else if (totalPdfDeclarado > 0) {
      mensajeValidacion = `La suma de partidas detectadas es $${totalGeneral.toLocaleString('es-MX', { minimumFractionDigits: 2 })}. El total del documento es $${totalPdfDeclarado.toLocaleString('es-MX', { minimumFractionDigits: 2 })} (Diferencia: $${diff.toLocaleString('es-MX', { minimumFractionDigits: 2 })}). Requiere revisión manual.`;
    } else mensajeValidacion = 'No se detectó un total declarado para cotejar las partidas. Requiere revisión manual.';

    return {
      rubros,
      totales: {
        impuestos_derechos: Number(impDerechos.toFixed(2)),
        honorarios: Number(honorarios.toFixed(2)),
        gastos_terceros: Number(gastosTerceros.toFixed(2)),
        total_general: Number(totalGeneral.toFixed(2))
      },
      total_notaria: Number(totalGeneral.toFixed(2)),
      total_pdf_declarado: Number(totalPdfDeclarado.toFixed(2)),
      suma_valida: sumaValida,
      mensaje_validacion: mensajeValidacion,
      diferencia_monto: Number(diff.toFixed(2)),
      metadata,
      debug: {
        nombre_archivo: filename,
        numero_paginas: numPages,
        caracteres_extraidos: rawText.length
      }
    };
  } catch (error: any) {
    console.error('Error in extractPresupuestoData:', error instanceof Error ? error.name : 'UNKNOWN_ERROR');
    return {
      rubros: [],
      totales: { impuestos_derechos: 0, honorarios: 0, gastos_terceros: 0, total_general: 0 },
      total_notaria: 0,
      total_pdf_declarado: 0,
      suma_valida: false,
      mensaje_validacion: 'No se pudo leer el PDF. Si es un escaneo o está dañado, revisa el archivo manualmente.',
      diferencia_monto: 0,
      error: 'PDF_TEXT_UNAVAILABLE'
    };
  }
};

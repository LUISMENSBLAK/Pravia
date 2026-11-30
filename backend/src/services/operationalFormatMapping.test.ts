import { createHash } from 'node:crypto';
import { Document, Packer, Paragraph } from 'docx';
import { PDFDocument } from 'pdf-lib';
import { describe, expect, it, vi } from 'vitest';
import { readOperationalFormatMapping } from '../domain/operationalFormatMapping';
import { extractDocxText } from './docxText';
import { DOCX_MIME, PDF_MIME } from './functionalDocumentRenderer.service';
import { renderOperationalFormat } from './operationalFormatRenderer.service';
import { generateOperationalArtifactWithOpenAI, planLiteralProjectPatchesWithOpenAI } from './openaiDocument.service';

vi.mock('./openaiDocument.service', () => ({ generateOperationalArtifactWithOpenAI: vi.fn(), planLiteralProjectPatchesWithOpenAI: vi.fn() }));

const config = (placeholders: Record<string, string>) => ({ operational_format: { schema_version: 1, versions: { v1: { placeholders } } } });
const checksum = (source: Buffer) => createHash('sha256').update(source).digest('hex');
const economicContext = { actor: { userId: 'qa', organizationId: 'qa', membershipId: 'qa', sessionId: 'qa', role: 'DIRECCION' as const,
  permissions: [], scope: 'GLOBAL' as const }, idempotencyKey: 'qa', traceId: 'qa' };

describe('EXP-006 mapeo fijo de formatos institucionales', () => {
  it('rellena un DOCX con la versión autorizada, conserva lo fijo y nunca invoca OpenAI', async () => {
    const text = 'FORMATO SINTÉTICO QA · SIN VALIDEZ. Persona: {{nombre_visible}}. Identificador: {{rfc_faltante}}.';
    const original = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph(text)] }] }));
    const before = checksum(original);
    const mapping = readOperationalFormatMapping(config({ nombre_visible: 'nombre_busqueda', rfc_faltante: 'rfc' }), 'v1', 'COMPARECIENTE');
    const generated = await renderOperationalFormat(original, DOCX_MIME, {
      artifactName: 'Formato institucional propio QA', masterText: await extractDocxText(original),
      structuredData: { nombre_busqueda: 'PERSONA SINTÉTICA QA' }, currentPartyDocuments: [], economicContext,
    }, mapping);
    expect(await extractDocxText(generated.buffer)).toContain('FORMATO SINTÉTICO QA · SIN VALIDEZ. Persona: PERSONA SINTÉTICA QA. Identificador: [PENDIENTE: DATO NO DISPONIBLE].');
    expect(generated.missing_fields).toEqual(['rfc_faltante']);
    expect(generated.model).toBe('CONFIGURED_MAPPING_V1');
    expect(checksum(original)).toBe(before);
    expect(generateOperationalArtifactWithOpenAI).not.toHaveBeenCalled();
    expect(planLiteralProjectPatchesWithOpenAI).not.toHaveBeenCalled();
  });

  it('rellena un campo de texto PDF sin añadir páginas ni sustituir el original', async () => {
    const pdf = await PDFDocument.create();
    const page = pdf.addPage();
    pdf.getForm().createTextField('Numero expediente').addToPage(page, { x: 30, y: 120, width: 250, height: 20 });
    const source = Buffer.from(await pdf.save());
    const before = checksum(source);
    const mapping = readOperationalFormatMapping(config({ 'Numero expediente': 'expediente.numero_pravia' }), 'v1', 'EXPEDIENTE');
    const generated = await renderOperationalFormat(source, PDF_MIME, { artifactName: 'Formato PDF sintético', masterText: '',
      structuredData: { expediente: { numero_pravia: 'EXP-QA-001' } }, currentPartyDocuments: [], economicContext }, mapping);
    const filled = await PDFDocument.load(generated.buffer);
    expect(filled.getPageCount()).toBe(1);
    expect(filled.getForm().getTextField('Numero expediente').getText()).toBe('EXP-QA-001');
    expect(checksum(source)).toBe(before);
  });

  it('no traslada un mapeo a versiones o sujetos distintos ni lee rutas arbitrarias', () => {
    for (const [raw, version, subject] of [
      [config({ campo: 'nombre_busqueda' }), 'v2', 'COMPARECIENTE'],
      [config({ campo: 'comparecientes.0.datos.curp' }), 'v1', 'EXPEDIENTE'],
      [config({ campo: 'expediente.numero_pravia' }), 'v1', 'COMPARECIENTE'],
      [config({ 'constructor.prototype': 'nombre_busqueda' }), 'v1', 'COMPARECIENTE'],
    ] as const) expect(() => readOperationalFormatMapping(raw, version, subject)).toThrow(expect.objectContaining({ code: 'EXP006_CONFIGURED_MAPPING_INVALID' }));
    expect(readOperationalFormatMapping({ quote_economic: {} }, 'v1', 'EXPEDIENTE')).toBeNull();
  });
});

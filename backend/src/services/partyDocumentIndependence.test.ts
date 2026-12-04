import { createHash } from 'node:crypto';
import JSZip from 'jszip';
import { expect, it, vi } from 'vitest';
import { independentPartyEvidence, isPraviaGeneratedPartyEvidence } from './partyDocumentIndependence';
import { partyDocumentSources, resolvePartyAddresses } from '../domain/partyDocumentPolicy';

const known = { tipo: 'EXP006_PLANTILLA_FORMATO', datos_extraidos: { exp006: { via: 'MAPEO_CONFIGURADO' } } };
it('ignora Generales generado por PRAVIA incluso al volverlo a cargar con otro nombre', async () => {
  const doc = (id: string, name: string) => ({ documentoId: id, nombreOriginal: name, tipoDocumento: 'OTROS',
    buffer: Buffer.from(id), mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' });
  const duplicate = doc('duplicado', 'Anexo 3 del usuario.docx'), external = doc('aportado', 'Generales PRAVIA.docx');
  const checksum = (input: typeof duplicate) => createHash('sha256').update(input.buffer).digest('hex');
  const findMany = vi.fn().mockResolvedValue([{ ...known, checksum_sha256: checksum(duplicate) },
    { ...known, datos_extraidos: { exp006: { via: 'CARGA_EXTERNA' } }, checksum_sha256: checksum(external) }]);
  const result = await independentPartyEvidence({ documento: { findMany } } as any, 'notaria-qa', [duplicate, external]);
  expect(result.accepted).toEqual([external]);
  expect(result.ignored).toEqual([duplicate]);
  expect(findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ organization_id:'notaria-qa' }) }));
  expect(isPraviaGeneratedPartyEvidence({ ...known, datos_extraidos: { exp006: { via:'IA' } } })).toBe(true);
  expect(isPraviaGeneratedPartyEvidence({ tipo:'FICHA_EXPEDIENTE', datos_extraidos: { source:'CFG-002' } })).toBe(true);
  expect(isPraviaGeneratedPartyEvidence({ tipo:'OTROS', datos_extraidos: known.datos_extraidos })).toBe(false);
  const sources = partyDocumentSources(result.accepted, [{ documento_id:'duplicado', tipo_documental:'GENERALES' }]);
  const address = resolvePartyAddresses([{ documento_id:'duplicado', tipo_sugerido:'DECLARADO', fuente:'Circular', calle:'Falsa' }], sources, false);
  expect(address.fields).toEqual([]);
  expect(address.observations).toEqual([]);
});

it('no usa un ZIP si incluye la copia exacta de un formato generado', async () => {
  const zip = new JSZip();
  const pdf = Buffer.from('%PDF-1.6\nFormato sintético generado');
  zip.file('Generales.pdf', pdf);
  const original = { nombreOriginal:'Paquete.zip', mimeType:'application/zip', buffer:await zip.generateAsync({ type:'nodebuffer' }) };
  const findMany = vi.fn().mockResolvedValue([{ ...known, checksum_sha256:createHash('sha256').update(pdf).digest('hex') }]);
  expect(await independentPartyEvidence({ documento:{ findMany } } as any, 'notaria-qa', [original])).toMatchObject({ accepted:[], ignored:[original] });
});

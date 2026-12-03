import JSZip from 'jszip';
import { afterEach, expect, it, vi } from 'vitest';
import { consolidatePartyDocuments, partyDocumentSources } from '../domain/partyDocumentPolicy';
import { extraerMultiplesDocumentos } from './openaiDocument.service';

afterEach(() => vi.unstubAllEnvs());

it.each([true, false])('conserva los datos rotulados del DOCX (sólo local: %s)', async (localOnly) => {
  const zip = new JSZip();
  const rows = ['ANEXO 3: FORMATO SINTÉTICO', 'Apellido paterno (Last Name): PRUEBA', 'Nombre(s) (First Name): ELENA',
    'Datos generales (General Data)', 'Estado civil (Marital Status): Soltera',
    'Correo electrónico (Email address): qa@example.test', 'Celular: indicado en el recibo adjunto', 'País / lugar de nacimiento: MÉXICO, TEPIC'];
  zip.file('word/document.xml', `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${rows.map(row => `<w:p><w:r><w:t>${row}</w:t></w:r></w:p>`).join('')}</w:body></w:document>`);
  const documents = [{ documentoId: 'native', tipoDocumento: 'OTROS', nombreOriginal: 'formato-sin-nombre-descriptivo.docx',
    mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: await zip.generateAsync({ type: 'nodebuffer' }) }];
  // The secondary reader may still contribute other documented fields, but
  // must not replace the explicit civil status or turn a reference into a phone.
  const providerFields = [
    { campo: 'estado_civil', valor: 'CASADA' }, { campo: 'telefono', valor: '5550100100' },
    { campo: 'lugar_nacimiento', valor: 'TEPIC', fragmento: 'País / lugar de nacimiento: MÉXICO, TEPIC' },
  ].map(field => ({ ...field, documento_id: 'native', confianza: 'LECTURA_CLARA' }));
  const execute = vi.fn().mockResolvedValue({ status: 'completed', output: [{ content: [{ type: 'output_text',
    text: JSON.stringify({ campos: providerFields, alertas: [], tipos_documentales: [] }),
  }] }] });
  vi.stubEnv('AI_IDENTITY_LOCAL_ONLY', String(localOnly));
  const result = await extraerMultiplesDocumentos(documents, {
    actor: { userId: 'qa', organizationId: 'qa', membershipId: 'qa', role: 'DIRECCION', permissions: [], sessionId: 'qa', scope: 'GLOBAL' },
    gateway: { execute }, idempotencyKey: 'general-qa', traceId: 'general-qa', fullProfile: true,
  });
  const { values, proposals } = consolidatePartyDocuments(result.campos, partyDocumentSources(documents, result.tipos_documentales));
  expect(result.errores).toEqual([]);
  expect(execute).toHaveBeenCalledTimes(localOnly ? 0 : 1);
  expect(values).toMatchObject({ estado_civil: 'SOLTERO', correo: 'qa@example.test' });
  expect(values.telefono).toBeUndefined();
  expect(values.lugar_nacimiento).toBe(localOnly ? undefined : 'TEPIC');
  expect(proposals.correo).toMatchObject({ documento_id: 'native', fuente: documents[0].nombreOriginal,
    fragmento: 'Correo electrónico (Email address): qa@example.test', confianza: 'LECTURA_CLARA' });
  expect(proposals.correo.pagina).toBeUndefined();
});

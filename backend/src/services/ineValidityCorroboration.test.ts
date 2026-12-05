import { afterEach, expect, it, vi } from 'vitest';
import { consolidatePartyDocuments, partyDocumentSources } from '../domain/partyDocumentPolicy';
import { extraerMultiplesDocumentos } from './openaiDocument.service';

const mock = vi.hoisted(() => ({ ocr: vi.fn() }));
vi.mock('./identityDocumentOcr.service', async importOriginal => ({
  ...await importOriginal<typeof import('./identityDocumentOcr.service')>(),
  extractIdentityImageWithLocalOcr: mock.ocr,
}));

const images = ['frente', 'reverso'].map(documentoId => ({
  documentoId, tipoDocumento: 'IDENTIFICACION', nombreOriginal: `${documentoId} QA.jpg`,
  mimeType: 'image/jpeg', buffer: Buffer.from('imagen sintética'),
}));
const holder = { holder: 'PRUEBA MUESTRA PERSONA', birth: '850104', page: 1 };
const front = { ...holder, startYear: '2021' };
const reverse = { ...holder, cic: 'IDMEX123456789', expiry: '311231' };

afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

async function extract(rear = reverse) {
  vi.stubEnv('AI_IDENTITY_LOCAL_ONLY', 'true');
  mock.ocr.mockImplementation(async (_buffer, document_id) => ({
    document_id, recognized: true, fields: [], identificadores_ine: {}, warnings: [],
    ine_validity_evidence: document_id === 'frente' ? { fronts: [front], reverses: [] } : { fronts: [], reverses: [rear] },
  }));
  const execute = vi.fn();
  const result = await extraerMultiplesDocumentos(images, {
    actor: { userId: 'qa', organizationId: 'qa', membershipId: 'qa', role: 'DIRECCION', permissions: [], sessionId: 'qa', scope: 'GLOBAL' },
    gateway: { execute }, idempotencyKey: 'validity-qa', traceId: 'validity-qa', fullProfile: true,
  });
  expect(execute).not.toHaveBeenCalled();
  return result;
}

it('propone la vigencia en perfiles completos y no expone las lecturas internas', async () => {
  const result = await extract();
  const { values, proposals } = consolidatePartyDocuments(result.campos, partyDocumentSources(images, result.tipos_documentales));
  expect(values.fecha_expedicion_identificacion).toBeUndefined();
  expect(values).toMatchObject({ fecha_vencimiento_identificacion: '2031-12-31' });
  expect(proposals.fecha_vencimiento_identificacion).toMatchObject({ documento_id: 'frente', pagina: 1,
    confianza: 'LECTURA_DUDOSA', fragmento: expect.stringContaining('reverso QA.jpg · p. 1') });
  expect(result.documentos_ine).toHaveLength(2);
  expect(result.documentos_ine?.some(document => 'ine_validity_evidence' in document)).toBe(false);
});

it('deja la vigencia pendiente si los documentos no coinciden en nacimiento', async () => {
  const result = await extract({ ...reverse, birth: '840104' });
  expect(result.campos.some(field => field.campo.startsWith('fecha_'))).toBe(false);
  expect(result.alertas).toEqual(expect.arrayContaining([expect.stringContaining('no acreditó toda la vigencia')]));
});

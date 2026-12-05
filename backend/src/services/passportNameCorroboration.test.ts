import { afterEach, describe, expect, it, vi } from 'vitest';
import { consolidatePartyDocuments, partyDocumentSources } from '../domain/partyDocumentPolicy';
import { extraerMultiplesDocumentos } from './openaiDocument.service';

const mock = vi.hoisted(() => ({ passport: vi.fn(), scanned: vi.fn() }));
vi.mock('./identityDocumentOcr.service', async importOriginal => ({
  ...await importOriginal<typeof import('./identityDocumentOcr.service')>(),
  extractIdentityPdfWithLocalOcr: mock.passport,
  readSmallScannedPdf: mock.scanned,
}));

const doc = (documentoId: string, tipoDocumento: string, nombreOriginal: string) => ({
  documentoId, tipoDocumento, nombreOriginal, mimeType: 'application/pdf', buffer: Buffer.from('%PDF-QA'),
});
const pass = doc('pass', 'PASAPORTE', 'Pasaporte QA.pdf');
const birth = doc('birth', 'ACTA_NACIMIENTO', 'Acta de nacimiento QA.pdf');
const birth2 = doc('birth2', 'ACTA_NACIMIENTO', 'Acta de nacimiento B QA.pdf');
const OCR = (values: string) => [{ page: 1, text: `Acta de nacimiento\nDatos de la persona registrada\n${values}\nNombre(s)     Primer Apellido     Segundo Apellido` }];

afterEach(() => { vi.unstubAllEnvs(); vi.resetAllMocks(); });

async function extract(documents = [pass, birth],passport={given:'ELISA',family:'DE LA TORRE PRUEBA',issuer:'MEX',page:1}) {
  vi.stubEnv('AI_IDENTITY_LOCAL_ONLY', 'true');
  mock.passport.mockResolvedValue({ recognized: true, fields: [], identificadores_ine: {}, passport_name:passport });
  const execute = vi.fn();
  const result = await extraerMultiplesDocumentos(documents, {
    actor: { userId: 'qa', organizationId: 'qa', membershipId: 'qa', role: 'DIRECCION', permissions: [], sessionId: 'qa', scope: 'GLOBAL' },
    gateway: { execute }, idempotencyKey: 'names-qa', traceId: 'names-qa', fullProfile: true,
  });
  expect(execute).not.toHaveBeenCalled();
  return { ...consolidatePartyDocuments(result.campos, partyDocumentSources(documents, result.tipos_documentales)), alerts: result.alertas };
}

describe('Cotejo local de los apellidos del pasaporte', () => {
  it('un pasaporte estadounidense basta para separar JOHN de SMITH sin inventar segundo apellido',async()=>{
    const result=await extract([pass],{given:'JOHN',family:'SMITH',issuer:'USA',page:1});
    expect(result.values).toMatchObject({nombre:'JOHN',apellido_paterno:'SMITH'});expect(result.values.apellido_materno).toBeUndefined();
  });
  it('conserva un apellido compuesto y la procedencia de pasaporte y acta', async () => {
    mock.scanned.mockResolvedValue(OCR('ELISA      DE LA TORRE      PRUEBA'));
    const result = await extract();
    expect(result.values).toMatchObject({ nombre: 'ELISA', apellido_paterno: 'DE LA TORRE', apellido_materno: 'PRUEBA', autoridad_emisora: 'Secretaría de Relaciones Exteriores' });
    expect(result.proposals.apellido_materno).toMatchObject({ documento_id: 'pass', pagina: 1, fragmento: expect.stringContaining(birth.nombreOriginal), confianza: 'LECTURA_DUDOSA' });
    expect(result.values.aliases).toBeUndefined();
  });

  it('no completa los nombres si el acta corresponde a otro titular', async () => {
    mock.scanned.mockResolvedValue(OCR('MARÍA      DE LA TORRE      PRUEBA'));
    expect((await extract()).values.apellido_materno).toBeUndefined();
  });

  it('no elige entre dos separaciones compatibles con el mismo texto mecánico', async () => {
    mock.scanned.mockResolvedValueOnce(OCR('ELISA      DE LA TORRE      PRUEBA')).mockResolvedValueOnce(OCR('ELISA      DE LA      TORRE PRUEBA'));
    const result = await extract([pass, birth, birth2]);
    expect(result.values.apellido_materno).toBeUndefined();
    expect(result.alerts).toEqual(expect.arrayContaining([expect.stringContaining('más de una separación de apellidos')]));
  });
});

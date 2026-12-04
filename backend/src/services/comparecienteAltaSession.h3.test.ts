import { beforeEach, describe, expect, it, vi } from 'vitest';

const ids = vi.hoisted(() => ({
  organization: '00000000-0000-4000-8000-000000009001',
  user: '00000000-0000-4000-8000-000000009002',
  session: '00000000-0000-4000-8000-000000009003',
  compareciente: '00000000-0000-4000-8000-000000009004',
}));

const network = vi.hoisted(() => ({ uploadFile: vi.fn(), deleteFile: vi.fn(), downloadFile: vi.fn(), extract: vi.fn() }));
const fixture = vi.hoisted(() => {
  let session: any;
  let compareciente: any = null;
  let personaFisica: any = null;
  const events: any[] = [];
  const queries: any[] = [];
  const reset = () => {
    session = {
      id: ids.session, organization_id: ids.organization, usuario_id: ids.user,
      estatus: 'PENDIENTE_CONFIRMACION', expires_at: new Date('2099-01-01T00:00:00.000Z'),
      archived_at: null, borrador_json: {}, cargasTemporales: [], correlation_id: 'correlation-assisted',
    };
    compareciente = null; personaFisica = null; events.splice(0); queries.splice(0);
  };
  reset();
  const db: any = {
    $executeRaw: vi.fn().mockResolvedValue(undefined),
    $executeRawUnsafe: vi.fn().mockResolvedValue(undefined),
    $transaction: vi.fn(async (callback: any) => callback(db)),
    user: {
      findFirst: vi.fn().mockResolvedValue({ id: ids.user, activo: true }),
      findUnique: vi.fn().mockResolvedValue({ id: ids.user, activo: true }),
    },
    comparecienteAltaSession: {
      findUnique: vi.fn().mockImplementation(() => Promise.resolve({ ...session, cargasTemporales: [] })),
      findFirst: vi.fn().mockImplementation(() => Promise.resolve({ ...session, cargasTemporales: [] })),
      update: vi.fn().mockImplementation(({ data }: any) => { session = { ...session, ...data }; return Promise.resolve(session); }),
    },
    compareciente: {
      create: vi.fn().mockImplementation(({ data }: any) => { compareciente = { id: ids.compareciente, organization_id: ids.organization, ...data }; return Promise.resolve(compareciente); }),
      findFirst: vi.fn().mockImplementation(({ where, include }: any) => {
        if (!compareciente || where.id !== compareciente.id || (where.organization_id && where.organization_id !== ids.organization)) return Promise.resolve(null);
        if (include) return Promise.resolve({ ...compareciente, personaFisica, personaMoral: null, aliases: [], identificaciones: [] });
        return Promise.resolve(compareciente);
      }),
    },
    personaFisica: {
      findFirst: vi.fn().mockResolvedValue(null),
      create: vi.fn().mockImplementation(({ data }: any) => { personaFisica = { id: 'pf-1', ...data }; return Promise.resolve(personaFisica); }),
    },
    personaMoral: { findFirst: vi.fn().mockResolvedValue(null), create: vi.fn() },
    comparecienteAlias: { create: vi.fn() },
    comparecienteContacto: { create: vi.fn() },
    comparecienteDomicilio: { create: vi.fn() },
    comparecienteIdentificacion: { create: vi.fn() },
    cargaTemporalDocumento: { findMany: vi.fn().mockResolvedValue([]), update: vi.fn() },
    documento: { create: vi.fn(), findMany: vi.fn().mockResolvedValue([]) },
    comparecienteDocumento: { create: vi.fn() },
    comparecienteDatoFuente: { create: vi.fn() },
    auditLog: { create: vi.fn().mockResolvedValue({}) },
    domainEventOutbox: { create: vi.fn().mockImplementation(({ data }: any) => { const event = { id: `event-${events.length + 1}`, ...data }; events.push(event); return Promise.resolve(event); }) },
    screeningSource: { findMany: vi.fn().mockResolvedValue([]) },
    screeningSourceExecution: { create: vi.fn() },
    complianceScreeningResult: {
      findFirst: vi.fn().mockImplementation(({ where }: any) => Promise.resolve(queries.find((item) => item.organization_id === where.organization_id && item.trigger_key === where.trigger_key && item.contract_version === where.contract_version) || null)),
      create: vi.fn().mockImplementation(({ data }: any) => { const query = { id: `query-${queries.length + 1}`, ...data }; queries.push(query); return Promise.resolve(query); }),
      update: vi.fn().mockImplementation(({ where, data }: any) => { const query = queries.find((item) => item.id === where.id); Object.assign(query, data); return Promise.resolve(query); }),
    },
  };
  return { db, events, queries, reset, getSession: () => session };
});

vi.mock('../config/prisma', () => ({ prisma: fixture.db, default: fixture.db }));
vi.mock('../auth/actorContext', () => ({ requireActorContext: () => ({ organizationId: ids.organization, userId: ids.user, sessionId: 'session-auth' }) }));
vi.mock('./supabase.service', () => ({ uploadFile: network.uploadFile, deleteFile: network.deleteFile, downloadFile: network.downloadFile }));
vi.mock('./openaiDocument.service', () => ({
  extraerMultiplesDocumentos: network.extract,
  missingApplicableComparecienteFields: vi.fn().mockReturnValue(['rfc']),
  curpToFechaNacimiento: vi.fn(), extraerFolioIneMrz: vi.fn(), autoridadPorTipoDocumento: vi.fn(), getOpenAIModelName: vi.fn(),
}));

import { ComparecienteAltaSessionService } from './comparecienteAltaSession.service';

describe('H3-F-001 · alta asistida canónica', () => {
  beforeEach(() => { fixture.reset(); vi.clearAllMocks(); });
  it('PF-11 · reutiliza la evidencia procesada tras una extracción parcial', async () => {
    const docs = ['complete', 'pending'].map(id => ({
      id, nombre_original: id + '.pdf', tipo_documento: id === 'complete' ? 'GENERALES' : 'OTROS',
      mime_type: 'application/pdf', storage_key_temporal: 'private/' + id, organization_id: ids.organization,
      estado: 'TEMPORAL',
    }));
    fixture.db.cargaTemporalDocumento.findMany.mockResolvedValueOnce(docs).mockResolvedValueOnce(docs)
      .mockResolvedValueOnce([{ ...docs[0], estado: 'PROCESADO' }, docs[1]]).mockResolvedValueOnce(docs);
    network.downloadFile.mockResolvedValue(Buffer.from('synthetic-bytes'));
    const savedField = {campo: 'correo', valor: 'qa@example.test', documento_id: 'complete', confianza: 'LECTURA_CLARA'};
    network.extract
      .mockResolvedValueOnce({ proveedor: 'QA', modelo: 'QA', alertas: [], campos: [savedField],
        errores: [{ documento_id: 'pending', nombre: 'pending.pdf', code: 'QA_FAILURE', error: 'Interrupción simulada' }] })
      .mockResolvedValueOnce({ proveedor: 'QA', modelo: 'QA', alertas: [], campos: [] });
    const first = await ComparecienteAltaSessionService.extraerDatosConIA(ids.session, docs.map(d=>d.id), undefined, 'initial');
    expect(first).toMatchObject({procesados: 1, errores: [{documento_id: 'pending'}], values: {correo: 'qa@example.test'}});
    expect(fixture.db.cargaTemporalDocumento.update.mock.calls.map(([args]: any[]) => args.where.id)).toEqual(['complete']);
    const retry = await ComparecienteAltaSessionService.extraerDatosConIA(ids.session, docs.map(d=>d.id), undefined, 'retry');
    expect(network.extract.mock.calls[1][0].map((document: {documentoId:string}) => document.documentoId)).toEqual(['pending']);
    expect(network.downloadFile.mock.calls.flat().filter(path => path === 'private/complete')).toHaveLength(1);
    expect(retry).toMatchObject({procesados:1, reutilizados:1, errores:[], propuesta:{correo:{documento_id:'complete',valor:'qa@example.test'}}});
    expect(retry.borrador_actualizado).not.toHaveProperty('_ia_checkpoint_v1');
  });
  it('no elimina datos manuales ausentes ni deduce la autoridad del nombre de un archivo', async () => {
    fixture.getSession().borrador_json = { telefono: '3111234567', correo: 'qa@example.test', regimen_matrimonial: 'SEPARACION' };
    fixture.db.cargaTemporalDocumento.findMany.mockResolvedValueOnce([
      { id: 'photo', nombre_original: 'INE-no-legible.jpg', mime_type: 'image/jpeg', tipo_documento: 'IDENTIFICACION', storage_key_temporal: 'private/photo' },
    ]);
    network.downloadFile.mockResolvedValue(Buffer.from('synthetic-bytes'));
    network.extract.mockResolvedValueOnce({ campos: [], alertas: ['Ilegible'], proveedor: 'OpenAI', modelo: 'QA', tipo_persona_detectado: 'FISICA', identificadores_ine: { cic: '123456789', ocr: '1234567890123' }, domicilios_detectados: [{ tipo_sugerido: 'FISCAL', municipio: 'TEPIC' }] });
    const result = await ComparecienteAltaSessionService.extraerDatosConIA(ids.session, [], undefined, 'manual');
    expect(result.borrador_actualizado).toMatchObject({ telefono: '3111234567', correo: 'qa@example.test', regimen_matrimonial: 'SEPARACION' });
    expect(result.borrador_actualizado).not.toHaveProperty('autoridad_emisora');
    expect(result.identificadores_ine).toEqual({ cic: '123456789', ocr: '1234567890123' });
    expect(result.borrador_actualizado._ia_identificadores_ine).toEqual(result.identificadores_ine);
    expect(result.borrador_actualizado).not.toHaveProperty('dom_fiscal_ciudad');
    expect(result.borrador_actualizado).not.toHaveProperty('dom_fiscal_pais');
    expect(result.borrador_actualizado).not.toHaveProperty('dom_fiscal_municipio');
  });

  it('inicia la sesión con una consulta compatible con el scoping tenant-aware', async () => {
    await ComparecienteAltaSessionService.iniciarOSentarseSesion({
      usuario_id: ids.user,
      idempotency_key: 'uat-tenant-scope',
    });

    expect(fixture.db.user.findFirst).toHaveBeenCalledWith({ where: { id: ids.user } });
  });

  it('confirma la sesión, persiste un evento/Query H3 y el retry no duplica nada ni usa red', async () => {
    const params = {
      sessionId: ids.session, usuarioId: ids.user, documentosIntegrarIds: [],
      datosFormulario: { tipo_persona: 'FISICA', nombre: 'PERSONA', apellido_paterno: 'SINTETICA', apellido_materno: 'PRUEBA', nacionalidad: 'Mexicana' },
    };
    const first = await ComparecienteAltaSessionService.confirmarAltaDefinitiva(params);
    const retry = await ComparecienteAltaSessionService.confirmarAltaDefinitiva(params);

    expect(first.compareciente.id).toBe(ids.compareciente); expect(retry.compareciente.id).toBe(ids.compareciente);
    expect(fixture.db.compareciente.create).toHaveBeenCalledTimes(1);
    expect(fixture.events).toHaveLength(1); expect(fixture.events[0]).toMatchObject({ event_type: 'ComparecienteCreado', aggregate_id: ids.compareciente });
    expect(fixture.queries).toHaveLength(1); expect(fixture.queries[0]).toMatchObject({ contract_version: 'CUM-LST-001', query_kind: 'MASTER', trigger_reason: 'COMPARECIENTE_CREATED', execution_state: 'NOT_CONFIGURED' });
    expect(fixture.getSession()).toMatchObject({ estatus: 'COMPLETADO' });
    expect(network.uploadFile).not.toHaveBeenCalled(); expect(network.downloadFile).not.toHaveBeenCalled(); expect(network.extract).not.toHaveBeenCalled();
  });

  it('traslada el hash del original temporal al documento definitivo sin reescribir Storage', async () => {
    const hash = 'c'.repeat(64);
    fixture.db.cargaTemporalDocumento.findMany.mockResolvedValueOnce([{ id: 'temp', nombre_original: 'qa.pdf', storage_key_temporal: 'private/qa.pdf', tipo_documento: 'IDENTIFICACION', mime_type: 'application/pdf', tamano_bytes: 42, sha256: hash }]);
    fixture.db.documento.create.mockResolvedValueOnce({ id: 'official' });
    await ComparecienteAltaSessionService.confirmarAltaDefinitiva({ sessionId: ids.session, usuarioId: ids.user, documentosIntegrarIds: ['temp'], datosFormulario: { tipo_persona: 'FISICA', nombre: 'QA' } });
    expect(fixture.db.documento.create).toHaveBeenCalledWith({ data: expect.objectContaining({ checksum_sha256: hash, storage_key: 'private/qa.pdf', size_bytes: 42 }) });
    expect(network.uploadFile).not.toHaveBeenCalled();
    expect(network.downloadFile).not.toHaveBeenCalled();
  });

  it('traslada página y fragmento sólo de la fuente que queda vinculada al alta definitiva', async () => {
    const included = { id: 'temp', nombre_original: 'qa.pdf', storage_key_temporal: 'private/qa.pdf',
      tipo_documento: 'IDENTIFICACION', mime_type: 'application/pdf', tamano_bytes: 42, sha256: 'a'.repeat(64) };
    const session = { ...fixture.getSession(), cargasTemporales: [included, { id: 'excluded' }], borrador_json: {
      _ia_propuesta: {
        correo: { valor: 'qa@example.test', documento_id: 'temp', pagina: 2, fragmento: 'Correo: qa@example.test', confianza: 'LECTURA_CLARA' },
        telefono: { valor: '5550100100', documento_id: 'excluded', pagina: 4, fragmento: 'No mostrar: archivo sin vínculo' },
      },
    } };
    fixture.db.comparecienteAltaSession.findUnique.mockResolvedValueOnce(session);
    fixture.db.comparecienteAltaSession.findFirst.mockResolvedValueOnce(session);
    fixture.db.cargaTemporalDocumento.findMany.mockResolvedValueOnce([included]);
    fixture.db.documento.create.mockResolvedValueOnce({ id: 'official' });
    await ComparecienteAltaSessionService.confirmarAltaDefinitiva({ sessionId: ids.session, usuarioId: ids.user,
      documentosIntegrarIds: [included.id], datosFormulario: { tipo_persona: 'FISICA', nombre: 'PERSONA QA', correo: 'qa@example.test', telefono: '5550100100' } });
    expect(fixture.db.comparecienteDatoFuente.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      organization_id: ids.organization, campo: 'correo', documento_id: 'official', estado: 'CONFIRMADO', pagina: 2, fragmento_fuente: 'Correo: qa@example.test',
    }) });
    expect(fixture.db.comparecienteDatoFuente.create).toHaveBeenCalledWith({ data: expect.objectContaining({
      campo: 'telefono', documento_id: null, pagina: null, fragmento_fuente: null,
    }) });
  });

  it('persiste domicilio social y fiscal en registros distintos al confirmar el alta moral', async () => {
    await ComparecienteAltaSessionService.confirmarAltaDefinitiva({ sessionId: ids.session, usuarioId: ids.user, documentosIntegrarIds: [], datosFormulario: {
      tipo_persona: 'MORAL', razon_social: 'SOCIEDAD QA', dom_social_calle: 'Calle social', dom_social_codigo_postal: '63001',
      dom_fiscal_calle: 'Calle fiscal', dom_fiscal_cp: '63002', dom_particular_calle: 'No aplica',
    } });
    const stored = fixture.db.comparecienteDomicilio.create.mock.calls.map(([arg]: any[]) => arg.data);
    expect(stored).toEqual([
      expect.objectContaining({ tipo: 'SOCIAL', calle: 'Calle social', codigo_postal: '63001', principal: true }),
      expect.objectContaining({ tipo: 'FISCAL', calle: 'Calle fiscal', codigo_postal: '63002', principal: false }),
    ]);
  });

  it('usa la selección actual del formulario aunque los archivos se hayan cargado antes del cambio de tipo', async () => {
    fixture.getSession().tipo_persona = 'FISICA';
    fixture.db.cargaTemporalDocumento.findMany.mockResolvedValueOnce([
      { id: 'corporate-csf', nombre_original: 'CSF sociedad.pdf', mime_type: 'application/pdf', tipo_documento: 'CONSTANCIA_FISCAL', storage_key_temporal: 'private/csf-qa' },
    ]);
    network.downloadFile.mockResolvedValue(Buffer.from('synthetic-bytes'));
    network.extract.mockResolvedValueOnce({ proveedor: 'OpenAI', modelo: 'QA', tipo_persona_detectado: 'FISICA',
      campos: [{ campo: 'razon_social', valor: 'SOCIEDAD QA', documento_id: 'corporate-csf', confianza: 'LECTURA_CLARA' }],
      domicilios_detectados: [{ tipo_sugerido: 'FISCAL', calle: 'Calle fiscal', fuente: 'CSF sociedad.pdf', documento_id: 'corporate-csf' }],
    });
    const result = await ComparecienteAltaSessionService.extraerDatosConIA(ids.session, [], undefined, 'selected-type', 'MORAL');
    expect(result.borrador_actualizado.tipo_persona).toBe('MORAL');
    expect(result.values).toMatchObject({ razon_social: 'SOCIEDAD QA', dom_social_calle: 'Calle fiscal', dom_fiscal_calle: 'Calle fiscal' });
    expect(result.values).not.toHaveProperty('dom_particular_calle');
    expect(result.propuesta.dom_social_calle).toMatchObject({ confianza: 'LECTURA_DUDOSA' });
  });

  it('conserva los errores parciales en el borrador y no marca procesada una fuente fallida', async () => {
    fixture.db.cargaTemporalDocumento.findMany.mockResolvedValueOnce([
      { id: 'local', nombre_original: 'constancia.pdf', mime_type: 'application/pdf', tipo_documento: 'CSF', storage_key_temporal: 'private/local' },
      { id: 'blocked', nombre_original: 'acta.pdf', mime_type: 'application/pdf', tipo_documento: 'OTRO', storage_key_temporal: 'private/blocked' },
    ]);
    network.downloadFile.mockResolvedValue(Buffer.from('synthetic-real-bytes'));
    const errors = [{ documento_id: 'blocked', nombre: 'acta.pdf', code: 'AI_EXTERNAL_DISABLED', error: 'IA deshabilitada' }];
    network.extract.mockResolvedValueOnce({ campos: [], alertas: [], errores: errors, proveedor: 'LOCAL', modelo: 'LOCAL', tipo_persona_detectado: 'FISICA' });
    const result = await ComparecienteAltaSessionService.extraerDatosConIA(ids.session, [], undefined, 'partial-request');
    expect(result.procesados).toBe(1);
    expect(result.errores).toEqual(errors);
    expect(fixture.getSession().borrador_json._ia_errores).toEqual(errors);
    expect(fixture.db.cargaTemporalDocumento.update).toHaveBeenCalledTimes(1);
    expect(fixture.db.cargaTemporalDocumento.update).toHaveBeenCalledWith({ where: { id: 'local', archived_at: null, vigencia: 'VIGENTE' }, data: { estado: 'PROCESADO' } });
    expect(fixture.db.compareciente.create).not.toHaveBeenCalled();
  });

  it('no envía un original alterado y sale de EN_EXTRACCION sin borrar el borrador', async () => {
    fixture.getSession().borrador_json = { telefono: 'QA' };
    fixture.db.cargaTemporalDocumento.findMany.mockResolvedValueOnce([{ id: 'bad', nombre_original: 'qa.pdf', mime_type: 'application/pdf',
      tipo_documento: 'CSF', storage_key_temporal: 'private/qa', sha256: 'a'.repeat(64) }]);
    network.downloadFile.mockResolvedValue(Buffer.from('original sintético alterado'));
    await expect(ComparecienteAltaSessionService.extraerDatosConIA(ids.session, [], undefined, 'changed')).rejects.toThrow('Ningún documento');
    expect(network.extract).not.toHaveBeenCalled();
    expect(fixture.getSession()).toMatchObject({ estatus: 'FALLIDO', borrador_json: { telefono: 'QA' } });
  });

  it('comprueba la notaría activa antes de tocar la sesión o descargar', async () => {
    fixture.getSession().organization_id = '00000000-0000-4000-8000-000000009010';
    await expect(ComparecienteAltaSessionService.extraerDatosConIA(ids.session, [], undefined, 'cross')).rejects.toMatchObject({ code: 'DOCUMENT_SOURCE_SCOPE' });
    expect(network.downloadFile).not.toHaveBeenCalled();
    expect(fixture.db.comparecienteAltaSession.update).not.toHaveBeenCalled();
  });
});

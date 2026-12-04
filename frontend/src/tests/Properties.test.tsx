import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { PropertyWorkspace } from '../features/properties/PropertyWorkspace';
import { PropertiesPage } from '../features/properties/PropertiesPage';
import { PropertiesTab } from '../features/cases/components/tabs/PropertiesTab';

const mocks = vi.hoisted(() => ({ list: vi.fn(), listDrafts: vi.fn(), startDraft: vi.fn(), get: vi.fn(), create: vi.fn(), update: vi.fn(), uploadDocument: vi.fn(), updateDocument: vi.fn(), unlinkDocument: vi.fn(), expedienteDocuments: vi.fn(), importExpedienteDocument: vi.fn(), documentUrl: vi.fn(), propose: vi.fn(), applyProposal: vi.fn(), pdfIndex: vi.fn(), advancePdfIndex: vi.fn() }));
const expedienteMocks = vi.hoisted(() => ({ listProperties: vi.fn(), propertyCatalogs: vi.fn(), searchProperties: vi.fn(), previewProperty: vi.fn(), applyProperty: vi.fn() }));
vi.mock('../features/properties/properties.service', () => ({ propertiesService: mocks }));
vi.mock('../features/cases/expedientes.service', () => ({ expedientesService: expedienteMocks }));
vi.mock('../features/auth/AuthProvider', () => ({ useAuth: () => ({ user: { permissions: ['expedientes.read', 'expedientes.write', 'documentos.read', 'documentos.write', 'documentos.unlink', 'ia.execute'] } }) }));

const record: any = {
  id: 'property-1', version: 2, apodo: 'Casa Bucerías', clave_catastral: 'CAT-001', cuenta_predial: 'PRED-001', folio_real: 'FR-001', updated_at: '2026-09-01T12:00:00.000Z', datos_registrales: { libro: '12' },
  ubicacion_texto: 'Zona centro', calle: 'México', numero_exterior: '10', municipio: 'Bahía de Banderas', estado: 'Nayarit', pais: 'México',
  superficie_terreno_m2: '350.2500', superficie_construccion_m2: '180.0000', superficie_construccion_comercial_m2: null,
  valor_catastral: '1200000.00', valor_avaluo: '1800000.00', valor_operacion: '1900000.00', regimen: 'Propiedad privada', descripcion: 'Casa habitación',
  colindancias: [{ id: 'b-1', orden: 0, referencia: 'Del vértice 1 al 2', medida: '12.5', unidad: 'm', colindante: 'Lote 4', descripcion: '' }],
  documentos: [{ id: 'link-1', documento_id: 'doc-1', tipo_vinculo: 'TÍTULO', estatus: 'ACTIVO', vigencia: 'VIGENTE', es_antecedente_principal: true, origen: 'CARGA_DIRECTA', documento: { id: 'doc-1', nombre_original: 'titulo.pdf', mime_type: 'application/pdf', size_bytes: 1200, fecha_carga: '2026-08-28T12:00:00Z' } }], expedientes: [],
  actividad: [{ id: 'audit-1', accion: 'LINK_PROPERTY_DOCUMENT', entidad: 'PredioDocumento', created_at: '2026-09-01T12:00:00.000Z', usuario: { id: 'user-1', nombre: 'Elena', apellido: 'QA' } }],
};
const draft = { id: 'property-new', version: 1, es_borrador: true, pais: 'México', documentos: [], expedientes: [], colindancias: [], updated_at: '2026-09-01T12:00:00.000Z' };

const renderPath = (path: string) => render(<MemoryRouter initialEntries={[path]}><Routes><Route path="/predios" element={<PropertiesPage />} /><Route path="/predios/nuevo" element={<PropertyWorkspace />} /><Route path="/predios/:id" element={<PropertyWorkspace />} /><Route path="/expedientes/:id" element={<div>Regreso seguro al expediente</div>} /></Routes></MemoryRouter>);

describe('PRD-001 ficha maestra inmobiliaria', () => {
  it('crea el borrador al abrir el alta y permite cargar documentos sin apodo', async () => {
    renderPath('/predios/nuevo');
    expect(await screen.findByRole('heading', { name: 'Nuevo predio / inmueble' })).toBeInTheDocument();
    expect(screen.getByText(/Puedes cargar documentos sin capturar el apodo/)).toBeInTheDocument();
    expect(screen.getByLabelText('Apodo / nombre corto')).toHaveValue('');
    expect(screen.getByLabelText('Archivo')).toHaveAttribute('multiple');
    expect(mocks.startDraft).toHaveBeenCalledWith(expect.stringMatching(/^[0-9a-f-]{36}$/));
    expect(mocks.propose).not.toHaveBeenCalled();
  });
  beforeEach(() => { vi.clearAllMocks(); mocks.list.mockResolvedValue({ data: [record] }); mocks.listDrafts.mockResolvedValue([]); mocks.startDraft.mockResolvedValue(draft); mocks.get.mockImplementation(async id => id === draft.id ? draft : record); mocks.update.mockResolvedValue(record); mocks.updateDocument.mockResolvedValue(record); mocks.unlinkDocument.mockResolvedValue({ success: true, master_document_preserved: true }); mocks.expedienteDocuments.mockResolvedValue([]); mocks.propose.mockResolvedValue({ extraccion_id: 'extract-1', documentos: [{ id: 'doc-1', nombre: 'titulo.pdf' }], propuestas: [{ campo: 'folio_real', valor_actual: 'FR-001', valor_propuesto: 'FR-002', confianza: 'LECTURA_CLARA', fragmento_fuente: 'Folio real FR-002', fuentes: [{ documento_id: 'doc-1', nombre: 'titulo.pdf', valor: 'FR-002' }] }], alertas: [], faltantes: [], errores: [], conflictos: [], persisted_master: false }); mocks.applyProposal.mockResolvedValue({ ...record, version: 3, folio_real: 'FR-002' }); expedienteMocks.listProperties.mockResolvedValue({ data: [] }); expedienteMocks.propertyCatalogs.mockResolvedValue({ acts: [] }); });
  it('expone el catálogo maestro global con búsqueda y alta directa', async () => { renderPath('/predios'); expect(await screen.findByRole('link', { name: /Casa Bucerías/ })).toHaveAttribute('href', '/predios/property-1'); expect(screen.getByRole('heading', { name: 'Predios / Inmuebles' })).toBeInTheDocument(); expect(screen.getByRole('button', { name: 'Nuevo predio' })).toBeInTheDocument(); expect(screen.getByPlaceholderText(/Buscar por apodo/)).toBeInTheDocument(); });
  it('permite reanudar los borradores personales fuera del catálogo maestro', async () => {
    mocks.listDrafts.mockResolvedValueOnce([draft]);
    renderPath('/predios');
    const personal = await screen.findByRole('region', { name: 'Mis borradores' });
    expect(within(personal).getByRole('link', { name: /Reanudar borrador/ })).toHaveAttribute('href', '/predios/property-new');
    const catalog = await screen.findByRole('region', { name: 'Catálogo de predios' });
    expect(within(catalog).queryByText('Reanudar borrador')).not.toBeInTheDocument();
  });
  it('muestra las cinco secciones contractuales en una ficha completa', async () => { renderPath('/predios/property-1'); expect(await screen.findByRole('heading', { name: 'Casa Bucerías' })).toBeInTheDocument(); for (const heading of ['Datos generales', 'Registro y catastro', 'Superficies y valores', 'Medidas y colindancias', 'Documentos y antecedentes']) expect(screen.getByRole('heading', { name: heading })).toBeInTheDocument(); });
  it('ofrece la carga documental universal admitida por el backend', async () => { renderPath('/predios/property-1'); await screen.findByRole('heading', { name: 'Casa Bucerías' }); expect(screen.getByLabelText('Archivo')).toHaveAttribute('accept', '.pdf,.png,.jpg,.jpeg,.bmp,.webp,.doc,.docx,.xml,.zip'); });
  it('reanuda el OCR desde el checkpoint, busca la unidad y sólo incluye páginas a petición del usuario', async () => {
    const first = { total_pages: 7, processed_pages: 5, complete: false, next_page: 6, pages_to_review: [], matches: [], next_result_after_page: null };
    const last = { ...first, processed_pages: 7, next_page: null, pages_to_review: [7] };
    const result = { ...last, matches: [{ label: 'DEPARTAMENTO', identifier: 'B-711', snippet: 'Departamento B-711, superficie privativa', page: 6, method: 'OCR', confirmedIdentifierMatch: false }] };
    mocks.pdfIndex.mockResolvedValueOnce(first).mockResolvedValueOnce(last).mockResolvedValueOnce(result);
    mocks.advancePdfIndex.mockResolvedValueOnce({ indexed: 2 });
    const user = userEvent.setup();
    renderPath('/predios/property-1');
    await user.click(await screen.findByRole('checkbox', { name: 'titulo.pdf' }));
    await user.click(screen.getByRole('button', { name: 'Consultar índice local del PDF' }));
    await screen.findByText('5 de 7 páginas procesadas · Lectura parcial');
    await user.click(screen.getByRole('button', { name: 'Continuar indexación' }));
    expect(await screen.findByText('7 de 7 páginas procesadas · Lectura parcial')).toBeInTheDocument();
    expect(mocks.advancePdfIndex).toHaveBeenCalledWith('property-1', 'doc-1', undefined);
    await user.type(screen.getByRole('searchbox', { name: 'Buscar por unidad, folio o palabra' }), 'B-711');
    await user.click(screen.getByRole('button', { name: 'Buscar' }));
    const include = await screen.findByRole('button', { name: 'Incluir página 6' });
    expect(screen.getByPlaceholderText('Ej. 4-6, 9')).toHaveValue('');
    await user.click(include);
    expect(screen.getByPlaceholderText('Ej. 4-6, 9')).toHaveValue('6');
    await user.click(screen.getByRole('button', { name: /Extraer información con IA/ }));
    expect(mocks.propose).toHaveBeenCalledWith('property-1', ['doc-1'], { 'doc-1': '6' });
  });
  it('explica el régimen de propiedad sin perder el valor guardado', async () => {
    renderPath('/predios/property-1');
    const field = await screen.findByRole('textbox',{name:/Régimen de propiedad/i});
    await waitFor(()=>expect(field).toHaveValue('Propiedad privada'));
    expect(field).toHaveAccessibleDescription(/según el título/i);
  });
  it('sube un lote al borrador sin apodo y reintenta sólo el archivo fallido', async () => {
    const user = userEvent.setup();
    const a = new File(['A'], 'predial.pdf', { type: 'application/pdf' });
    const b = new File(['B'], 'avaluo.pdf', { type: 'application/pdf' });
    mocks.uploadDocument.mockResolvedValueOnce(draft).mockRejectedValueOnce(new Error('Carga interrumpida')).mockResolvedValueOnce(draft);
    renderPath('/predios/nuevo');
    await user.upload(await screen.findByLabelText('Archivo'), [a, b]);
    expect(mocks.uploadDocument).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Registrar predio' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Vincular documentos' }));
    expect(await screen.findByText(/1 de 2 documentos vinculados/)).toHaveTextContent('avaluo.pdf');
    await user.click(screen.getByRole('button', { name: 'Vincular documento' }));
    await screen.findByText('1 de 1 documentos vinculados.');
    expect(mocks.startDraft).toHaveBeenCalledTimes(1);
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.uploadDocument.mock.calls.map(([id, file]) => [id, file.name])).toEqual([['property-new', 'predial.pdf'], ['property-new', 'avaluo.pdf'], ['property-new', 'avaluo.pdf']]);
  });
  it('oculta históricos hasta abrirlos, no los ofrece a IA, los restaura y conserva la edición local', async () => {
    const historical = { ...record.documentos[0], id: 'link-2', documento_id: 'doc-2', vigencia: 'HISTORICO', documento: { ...record.documentos[0].documento, nombre_original: 'antiguo.pdf' } };
    mocks.get.mockResolvedValueOnce({ ...record, documentos: [...record.documentos, historical] });
    mocks.updateDocument.mockResolvedValueOnce({ ...record, documentos: [...record.documentos, { ...historical, vigencia: 'VIGENTE' }] });
    const user = userEvent.setup();
    renderPath('/predios/property-1');
    expect(await screen.findByText('Documentos históricos (1)')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Restaurar vigente' })).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox', { name: 'antiguo.pdf' })).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Colonia'), 'Cambio sin guardar');
    await user.click(screen.getByText('Documentos históricos (1)'));
    await user.click(screen.getByRole('button', { name: 'Restaurar vigente' }));
    expect(await screen.findByRole('checkbox', { name: 'antiguo.pdf' })).toBeInTheDocument();
    expect(mocks.updateDocument).toHaveBeenCalledWith('property-1', 'link-2', { vigencia: 'VIGENTE' });
    expect(screen.getByLabelText('Colonia')).toHaveValue('Cambio sin guardar');
  });
  it('preselecciona sólo datos claros en campos vacíos y deja intactos los discrepantes hasta confirmación', async () => {
    mocks.propose.mockResolvedValueOnce({
      extraccion_id: 'extract-clear', documentos: [{ id: 'doc-1', nombre: 'titulo.pdf' }], alertas: [], errores: [],
      propuestas: [
        { campo: 'colonia', valor_actual: null, valor_propuesto: 'Centro', confianza: 'LECTURA_CLARA', fuentes: [] },
        { campo: 'folio_real', valor_actual: 'FR-001', valor_propuesto: 'FR-002', confianza: 'LECTURA_CLARA', fuentes: [] },
        { campo: 'codigo_postal', valor_actual: null, valor_propuesto: '63732', confianza: 'LECTURA_CLARA', discrepancia: true, fuentes: [] },
      ],
    });
    const user = userEvent.setup();
    renderPath('/predios/property-1');
    await user.click(await screen.findByRole('checkbox', { name: 'titulo.pdf' }));
    await user.click(screen.getByRole('button', { name: /Extraer información con IA/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getAllByRole('radio', { name: 'Aceptar propuesto' }).map((radio) => (radio as HTMLInputElement).checked)).toEqual([true, false, false]);
    expect(mocks.applyProposal).not.toHaveBeenCalled();
    await user.click(within(dialog).getByRole('button', { name: 'Aplicar decisiones' }));
    expect(mocks.applyProposal).toHaveBeenCalledWith('property-1', 'extract-clear', 2, { colonia: 'ACCEPT', folio_real: 'KEEP', codigo_postal: 'KEEP' });
  });
  it('separa clave catastral, cuenta predial y folio real', async () => { renderPath('/predios/property-1'); await screen.findByDisplayValue('Casa Bucerías'); expect(screen.getByDisplayValue('CAT-001')).toBeInTheDocument(); expect(screen.getByDisplayValue('PRED-001')).toBeInTheDocument(); expect(screen.getByDisplayValue('FR-001')).toBeInTheDocument(); });
  it('presenta una referencia registral simple como texto humano y preserva JSON estructurado', async () => {
    mocks.get.mockResolvedValueOnce({ ...record, datos_registrales: { referencia: 'Libro 10, tomo 2, partida 77' } });
    const user = userEvent.setup();
    renderPath('/predios/property-1');
    expect(await screen.findByDisplayValue('Libro 10, tomo 2, partida 77')).toBeInTheDocument();
    expect(screen.queryByDisplayValue(/"referencia"/)).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Guardar ficha' }));
    expect(mocks.update).toHaveBeenCalledWith('property-1', expect.objectContaining({ datos_registrales: 'Libro 10, tomo 2, partida 77' }));
  });
  it('permite cinco o más colindancias sin formulario cardinal rígido', async () => { const user = userEvent.setup(); renderPath('/predios/property-1'); await screen.findByText('Segmento 1'); for (let index = 0; index < 5; index += 1) await user.click(screen.getByRole('button', { name: 'Agregar colindancia' })); expect(screen.getByText('Segmento 6')).toBeInTheDocument(); expect(screen.queryByLabelText('Norte')).not.toBeInTheDocument(); });
  it('requiere selección explícita antes de analizar IA', async () => { const user = userEvent.setup(); renderPath('/predios/property-1'); await screen.findByText('Extracción asistida'); expect(mocks.propose).not.toHaveBeenCalled(); const button = screen.getByRole('button', { name: /Extraer información con IA/ }); expect(button).toBeDisabled(); await user.click(screen.getByLabelText('titulo.pdf')); await user.click(screen.getByRole('button', { name: /Extraer información con IA/ })); await waitFor(() => expect(mocks.propose).toHaveBeenCalledWith('property-1', ['doc-1'])); });
  it('envía sólo el rango explícito del PDF seleccionado', async () => {
    const user = userEvent.setup();
    renderPath('/predios/property-1');
    await user.click(await screen.findByLabelText('titulo.pdf'));
    await user.type(screen.getByRole('textbox', { name: /Páginas de titulo\.pdf/ }), '4-6,9');
    await user.click(screen.getByRole('button', { name: /Extraer información con IA/ }));
    await waitFor(() => expect(mocks.propose).toHaveBeenCalledWith('property-1', ['doc-1'], { 'doc-1': '4-6,9' }));
  });
  it('muestra conflicto actual contra propuesto y conserva por defecto', async () => { const user = userEvent.setup(); renderPath('/predios/property-1'); await screen.findByText('Extracción asistida'); await user.click(screen.getByLabelText('titulo.pdf')); await user.click(screen.getByRole('button', { name: /Extraer información con IA/ })); const dialog = await screen.findByRole('dialog', { name: /Propuesta desde 1 fuente/ }); expect(within(dialog).getByText('FR-001')).toBeInTheDocument(); expect(within(dialog).getAllByText('FR-002').length).toBeGreaterThan(0); expect(within(dialog).getByLabelText('Conservar actual')).toBeChecked(); expect(mocks.applyProposal).not.toHaveBeenCalled(); });
  it('presenta datos registrales y colindancias de IA como texto humano, sin objetos ni JSON técnicos', async () => {
    mocks.propose.mockResolvedValueOnce({
      extraccion_id: 'extract-human', documentos: [{ id: 'doc-1', nombre: 'titulo.pdf' }], alertas: [], conflictos: [], persisted_master: false,
      propuestas: [
        { campo: 'datos_registrales', valor_actual: '{"referencia":"Libro 10, tomo 2"}', valor_propuesto: 'Libro 11, tomo 3', confianza: 'LECTURA_CLARA', fuentes: [] },
        { campo: 'colindancias', valor_actual: '[{"referencia":"Norte","medida":"20","unidad":"m","colindante":"Lote 12"}]', valor_propuesto: '[{"referencia":"Sur","medida":"22","unidad":"m","colindante":"Calle"}]', confianza: 'LECTURA_CLARA', fuentes: [] },
      ],
    });
    const user = userEvent.setup(); renderPath('/predios/property-1'); await screen.findByText('Extracción asistida'); await user.click(screen.getByLabelText('titulo.pdf')); await user.click(screen.getByRole('button', { name: /Extraer información con IA/ }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByText('Libro 10, tomo 2')).toBeInTheDocument();
    expect(within(dialog).getByText('1. Norte · 20 m · con Lote 12')).toBeInTheDocument();
    expect(within(dialog).queryByText(/\[object Object\]/)).not.toBeInTheDocument();
    expect(within(dialog).queryByText(/\{"referencia"/)).not.toBeInTheDocument();
  });
  it('acepta una propuesta sólo tras decisión humana', async () => { const user = userEvent.setup(); renderPath('/predios/property-1'); await screen.findByText('Extracción asistida'); await user.click(screen.getByLabelText('titulo.pdf')); await user.click(screen.getByRole('button', { name: /Extraer información con IA/ })); const dialog = await screen.findByRole('dialog'); await user.click(within(dialog).getByLabelText('Aceptar propuesto')); await user.click(within(dialog).getByRole('button', { name: 'Aplicar decisiones' })); await waitFor(() => expect(mocks.applyProposal).toHaveBeenCalledWith('property-1', 'extract-1', 2, { folio_real: 'ACCEPT' })); });
  it('reporta faltantes sin insertar DATO NO ENCONTRADO en la ficha', async () => {
    mocks.propose.mockResolvedValueOnce({ extraccion_id: 'extract-missing', documentos: [{ id: 'doc-1', nombre: 'titulo.pdf' }], propuestas: [], alertas: [], faltantes: ['folio_real'], errores: [], conflictos: [], persisted_master: false });
    const user = userEvent.setup(); renderPath('/predios/property-1'); await screen.findByText('Extracción asistida'); await user.click(screen.getByLabelText('titulo.pdf')); await user.click(screen.getByRole('button', { name: /Extraer información con IA/ }));
    const dialog = await screen.findByRole('dialog');
    await user.click(within(dialog).getByText('Campos sin propuesta (1)'));
    expect(within(dialog).getByText('Folio real')).toBeVisible();
    expect(within(dialog).queryByRole('button', { name: 'Aplicar decisiones' })).not.toBeInTheDocument();
    expect(screen.getByDisplayValue('FR-001')).toBeInTheDocument();
  });
  it('muestra actividad persistente y elimina sólo el vínculo documental con motivo', async () => {
    const user = userEvent.setup(); const prompt = vi.spyOn(window, 'prompt').mockReturnValue('DOCUMENTO DUPLICADO');
    mocks.get.mockResolvedValueOnce(record).mockResolvedValueOnce({ ...record, documentos: [], actividad: [{ id: 'audit-2', accion: 'UNLINK_PROPERTY_DOCUMENT', entidad: 'PredioDocumento', created_at: '2026-09-01T12:01:00.000Z', usuario: { id: 'user-1', nombre: 'Elena', apellido: 'QA' } }, ...record.actividad] });
    renderPath('/predios/property-1');
    expect(await screen.findByText('Documento cargado')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Eliminar titulo.pdf de la ficha' }));
    await waitFor(() => expect(mocks.unlinkDocument).toHaveBeenCalledWith('property-1', 'doc-1', 'DOCUMENTO DUPLICADO'));
    expect(await screen.findByText('Documento eliminado de la ficha')).toBeInTheDocument();
    prompt.mockRestore();
  });
  it('guarda el borrador sin salir del expediente de origen y sólo vuelve al registrar', async () => {
    const user = userEvent.setup();
    mocks.update.mockResolvedValueOnce({ ...draft, version: 2 }).mockResolvedValueOnce({ ...draft, version: 3, es_borrador: false });
    renderPath('/predios/nuevo?fromExpediente=exp-1&fromSection=predios');
    await user.click(await screen.findByRole('button', { name: 'Guardar borrador' }));
    await screen.findByText(/Borrador guardado/);
    expect(mocks.update).toHaveBeenCalledWith(draft.id, expect.objectContaining({ expected_version: 1 }));
    expect(mocks.update.mock.calls[0][1].confirmar_borrador).toBeUndefined();
    expect(screen.queryByText('Regreso seguro al expediente')).not.toBeInTheDocument();
    await user.type(screen.getByLabelText('Ubicación descriptiva'), 'Lote QA');
    await user.click(screen.getByRole('button', { name: 'Registrar predio' }));
    expect(await screen.findByText('Regreso seguro al expediente')).toBeInTheDocument();
    expect(mocks.update).toHaveBeenLastCalledWith(draft.id, expect.objectContaining({ expected_version: 2, confirmar_borrador: true, ubicacion_texto: 'Lote QA' }));
  });
  it('completa el auto-vínculo antes de limpiar el estado de retorno', async () => {
    mocks.get.mockResolvedValueOnce(record);
    expedienteMocks.propertyCatalogs.mockResolvedValueOnce({ acts: [{ id: 'act-1', tipo_acto: { nombre: 'Compraventa' } }] });
    expedienteMocks.previewProperty.mockResolvedValueOnce({ classification: 'SAFE', fingerprint: 'preview-1', impact: { added: [], removed_or_no_longer_applicable: [], retained: [], protected_work: { count: 0 } } });
    expedienteMocks.applyProperty.mockResolvedValueOnce({ data: { id: 'relation-1' } });
    render(<MemoryRouter initialEntries={[{ pathname: '/expedientes/exp-1', hash: '#predios', state: { prd001NewPredioId: 'property-1' } }]}><PropertiesTab expediente={{ id: 'exp-1', predios: [] } as any} /></MemoryRouter>);
    expect(await screen.findByRole('status')).toHaveTextContent('Inmueble creado y vinculado automáticamente al expediente.');
    expect(expedienteMocks.previewProperty).toHaveBeenCalledWith('exp-1', expect.objectContaining({ operation: 'LINK', predio_id: 'property-1', expediente_acto_ids: ['act-1'] }));
    expect(expedienteMocks.applyProperty).toHaveBeenCalledWith('exp-1', expect.objectContaining({ predio_id: 'property-1', preview_fingerprint: 'preview-1' }));
  });
  it('no presenta como error una búsqueda anterior cancelada al escribir', async () => {
    expedienteMocks.searchProperties.mockImplementation((_id: string, search: string, signal: AbortSignal) => new Promise((resolve, reject) => {
      const timer = window.setTimeout(() => resolve({ data: search ? [record] : [] }), search ? 10 : 500);
      signal.addEventListener('abort', () => { window.clearTimeout(timer); reject(new DOMException('Aborted', 'AbortError')); });
    }));
    const user = userEvent.setup();
    render(<MemoryRouter><PropertiesTab expediente={{ id: 'exp-1', predios: [] } as any} /></MemoryRouter>);
    await screen.findByRole('heading', { name: 'Predios / Inmuebles' });
    await user.click(screen.getByRole('button', { name: 'Vincular existente' }));
    await new Promise((resolve) => window.setTimeout(resolve, 220));
    await user.type(screen.getByPlaceholderText('Apodo, clave, cuenta, folio o domicilio'), 'Casa');
    expect(await screen.findByRole('button', { name: /Casa Bucerías/ })).toBeInTheDocument();
    expect(screen.queryByText('No pudimos buscar en el maestro inmobiliario.')).not.toBeInTheDocument();
  });
});

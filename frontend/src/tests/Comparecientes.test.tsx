import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { App } from '../app/App';

vi.mock('pdfjs-dist', () => ({
  version: '6.2.test',
  GlobalWorkerOptions: { workerSrc: '' },
  getDocument: vi.fn(() => ({
    promise: Promise.resolve({
      numPages: 2,
      getPage: vi.fn().mockResolvedValue({
        getViewport: ({ scale }: { scale: number }) => ({ width: 612 * scale, height: 792 * scale }),
        render: vi.fn(() => ({ promise: Promise.resolve(), cancel: vi.fn() })),
      }),
    }),
    destroy: vi.fn().mockResolvedValue(undefined),
  })),
}));
vi.mock('pdfjs-dist/build/pdf.worker.min.mjs?url', () => ({ default: '/pdf.worker.min.mjs' }));

const json=(body:unknown,status=200)=>new Response(JSON.stringify(body),{status,headers:{'Content-Type':'application/json'}});
const grants=['comparecientes.read','comparecientes.write','documentos.read','documentos.write','documentos.unlink','ia.execute','expedientes.read'];
const session={user:{id:'user-1',name:'Andrea Ruiz',role:'ADMINISTRACION',permissions:grants}};
const row={id:'party-1',tipo_persona:'FISICA',nombre:'MARÍA FERNANDA LÓPEZ RAMÍREZ',rfc:'LORM900101AA1',curp:'LORM900101MNLPZR08',expedientes_vinculados:3,documentos:{total:1},updated_at:'2026-08-12T17:00:00.000Z'};
const list={success:true,data:[row],metrics:{total:5,physical:3,legal:2},meta:{total:1,page:1,limit:20,pageSize:20,totalPages:1,hasPreviousPage:false,hasNextPage:false},definitions:{documents:'Documentos activos'}};
const detail:any={...row,nombre_busqueda:row.nombre,estatus:'ACTIVO',created_at:'2026-07-01T10:00:00.000Z',updated_at_material:row.updated_at,observaciones:'Revisión notarial pendiente',creado_por:{id:'user-1',nombre:'Andrea',apellido:'Ruiz'},personaFisica:{nombre:'MARÍA FERNANDA',apellido_paterno:'LÓPEZ',apellido_materno:'RAMÍREZ',nombre_completo_calculado:row.nombre,nacionalidad:'Mexicana',pep_estado:'NO',rfc:row.rfc,curp:row.curp},personaMoral:null,aliases:[],domicilios:[{id:'address-1',tipo:'PARTICULAR',calle:'Av. México',exterior:'120',colonia:'Centro',municipio:'Tepic',localidad:'Tepic',estado:'Nayarit',codigo_postal:'63000',pais:'México'}],contactos:[{id:'email-1',tipo:'CORREO',valor:'maria@example.mx'},{id:'phone-1',tipo:'TELEFONO',valor:'3111234567'}],identificaciones:[{id:'identity-1',principal:true,tipo_identificacion:'INE',numero:'4401',pais_emisor:'México'}],documentos:[{id:'link-1',categoria:'IDENTIFICACION',vigencia:'VIGENTE',documento:{id:'doc-1',nombre_original:'INE.pdf',mime_type:'application/pdf',size_bytes:22000,fecha_carga:'2026-08-01T10:00:00.000Z'}},{id:'link-2',categoria:'DOMICILIO',vigencia:'HISTORICO',documento:{id:'doc-2',nombre_original:'domicilio.png',mime_type:'image/png',size_bytes:12000,fecha_carga:'2026-08-02T10:00:00.000Z'}}],datosFuente:[],expedientes:[{id:'link-exp-1',expediente:{id:'exp-1',numero_pravia:'EXP-2026-0041',complianceReviews:[]}}],representacionesComoRepresentante:[],representacionesComoRepresentado:[],complianceSnapshots:[],actividad:[],health:[],capabilities:{canEdit:true,canUploadDocuments:true,canReadDocuments:true,canDeleteDocuments:true,canExtractWithAI:true,canArchive:true,allowsSoftDuplicateOverride:true,blocksExactIdentityDuplicate:true}};

function mockApi(options:{empty?:boolean;fail?:boolean;permissions?:string[];failUploadOnce?:string;withSources?:boolean}={}){
  let uploadFailed = false;
  return vi.stubGlobal('fetch',vi.fn(async(input:RequestInfo|URL,init?:RequestInit)=>{const url=String(input);
    if(url.endsWith('/auth/me'))return json({user:{...session.user,permissions:options.permissions||grants}});
    if(url.includes('/comparecientes/duplicados?'))return json({success:true,data:[]});
    if(url.includes('/comparecientes?'))return options.fail?json({error:'No disponible'},500):json(options.empty?{...list,data:[],metrics:{total:0,physical:0,legal:0},meta:{...list.meta,total:0}}:list);
    if(url.endsWith('/comparecientes/altas')&&init?.method==='POST')return json({session:{id:'11111111-1111-4111-8111-111111111111'}},201);
    if(url.includes('/comparecientes/altas/')&&url.endsWith('/documentos')&&init?.method==='POST')return json({documento:{id:'temp-1',nombre_original:'constancia.pdf'}},201);
    if(url.includes('/comparecientes/altas/')&&url.endsWith('/extraer')&&init?.method==='POST')return json({borrador_actualizado:{tipo_identificacion:'PASAPORTE',rfc:'LORM900101AA1',_ia_propuesta:{rfc:{valor:'LORM900101AA1',fuente:'Constancia Fiscal.pdf',estado:'PENDIENTE_CONFIRMACION'}}}});
    if(url.includes('/comparecientes/altas/')&&url.endsWith('/confirmar')&&init?.method==='POST')return json({compareciente:{id:'created-party'}});
    if(url.endsWith('/comparecientes/party-1/extraer-ia')&&init?.method==='POST')return json({success:true,data:{values:{ocupacion:'ARQUITECTA',...(options.withSources ? { telefono: '5550100100' } : {})},proposals:{ocupacion:{valor:'ARQUITECTA',fuente:'INE.pdf',estado:'PENDIENTE_CONFIRMACION'},...(options.withSources ? { telefono: { valor:'5550100100', fuente:'INE.pdf', documento_id:'doc-1', pagina:2, estado:'PENDIENTE_CONFIRMACION' } } : {})},conflicts:[],domicilios_detectados:[],identificadores_ine:{cic:'IDMEX183657717',ocr:'0747116375842'}}});
    if(url.includes('/comparecientes/party-1/documentos/')&&url.endsWith('/visualizar'))return new Response(new Blob(['preview'],{type:url.includes('doc-2')?'image/png':'application/pdf'}),{status:200});
    if(url.includes('/comparecientes/party-1/documentos/')&&url.endsWith('/descargar'))return new Response(new Blob(['download'],{type:'application/pdf'}),{status:200,headers:{'Content-Disposition':'attachment; filename="documento.pdf"'}});
    if(url.endsWith('/comparecientes/party-1')&&init?.method==='PATCH')return json({success:true,data:{}});
    if(url.endsWith('/comparecientes/party-1')){const permissions=options.permissions||grants;return json({success:true,data:{...detail,datosFuente:options.withSources?[
      {campo:'correo',documento_id:'doc-not-linked',pagina:2,estado:'CONFIRMADO',valor_confirmado:'maria@example.mx'},
      {campo:'correo',documento_id:'doc-2',pagina:1,estado:'CONFIRMADO',valor_confirmado:'otro@example.mx'},
      {campo:'correo',documento_id:'doc-1',pagina:2,estado:'CONFIRMADO',valor_confirmado:'maria@example.mx'},
    ]:[],capabilities:{...detail.capabilities,canEdit:permissions.includes('comparecientes.write'),canReadDocuments:permissions.includes('documentos.read'),canUploadDocuments:permissions.includes('documentos.write'),canDeleteDocuments:permissions.includes('documentos.unlink'),canExtractWithAI:permissions.includes('ia.execute')}}})}
    if(url.endsWith('/comparecientes/party-1/documentos')&&init?.method==='POST') {
      const file = (init.body as FormData).get('file') as File;
      if (file.name === options.failUploadOnce && !uploadFailed) { uploadFailed = true; return json({error:'Carga interrumpida'}, 503); }
      return json({success:true,data:{}},201);
    }
    if(url.includes('/comparecientes/party-1/documentos/')&&url.endsWith('/vigencia')&&init?.method==='PATCH')return json({success:true,data:{}});
    if(url.includes('/comparecientes/party-1/documentos/doc-1')&&init?.method==='DELETE')return json({success:true,data:{}});
    return json({},200);
  }));
}
const renderPath=(path:string)=>render(<MemoryRouter initialEntries={[path]}><App/></MemoryRouter>);

describe('Comparecientes client workspace',()=>{
  it('no pide campos societarios históricos en el alta de una persona moral', async () => {
    mockApi();
    const user = userEvent.setup();
    renderPath('/comparecientes/nuevo');
    await screen.findByRole('heading', { name: 'Nuevo compareciente' }, { timeout: 15_000 });
    await user.click(screen.getByRole('button', { name: 'Persona moral' }));
    expect(screen.getByLabelText(/Razón social/)).toBeVisible();
    expect(screen.queryByText('Datos societarios históricos')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Nombre comercial')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Folio mercantil')).not.toBeInTheDocument();
    expect(screen.queryByLabelText('Objeto social resumido')).not.toBeInTheDocument();
  });
  it('conserva los seis datos societarios históricos al editar y volver a cargar una ficha', async () => {
    mockApi();
    const normalFetch = fetch;
    const historic = { nombre_comercial: 'NOMBRE HISTÓRICO QA', duracion: '99 años', folio_mercantil: 'FOLIO QA',
      fecha_inscripcion_mercantil: '2021-08-03', estatus_societario: 'VIGENTE QA', objeto_social_resumido: 'OBJETO HISTÓRICO QA' };
    let profile = { razon_social: 'SOCIEDAD QA', ...historic };
    const handleFetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).endsWith('/comparecientes/party-1')) return normalFetch(input, init);
      if (init?.method === 'PATCH') {
        const payload = JSON.parse(String(init.body));
        expect(payload).toMatchObject({ razon_social: 'SOCIEDAD ACTUALIZADA', domicilio_social: { calle: 'Calle social QA' }, domicilio_fiscal: { calle: 'Calle fiscal QA' } });
        for (const key of Object.keys(historic)) expect(payload).not.toHaveProperty(key);
        profile = { ...profile, ...payload };
        return Promise.resolve(json({ success: true, data: {} }));
      }
      return Promise.resolve(json({ success: true, data: { ...detail, tipo_persona: 'MORAL', personaFisica: null, personaMoral: profile,
        domicilios: [{ tipo: 'SOCIAL', calle: 'Calle social QA' }, { tipo: 'FISCAL', calle: 'Calle fiscal QA' }],
      } }));
    });
    vi.stubGlobal('fetch', handleFetch);
    const user = userEvent.setup();
    const view = renderPath('/comparecientes/party-1');
    const reason = await screen.findByLabelText(/Razón social/);
    expect(screen.getByText('Datos societarios históricos').parentElement).not.toHaveAttribute('open');
    expect(screen.queryByLabelText('Nombre comercial')).not.toBeInTheDocument();
    await user.clear(reason);
    await user.type(reason, 'SOCIEDAD ACTUALIZADA');
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    await waitFor(() => expect(profile.razon_social).toBe('SOCIEDAD ACTUALIZADA'));
    view.unmount();
    renderPath('/comparecientes/party-1');
    expect(await screen.findByDisplayValue('SOCIEDAD ACTUALIZADA')).toBeVisible();
    expect(screen.getByDisplayValue('Calle social QA')).toHaveAttribute('name', 'dom_social_calle');
    expect(screen.getByDisplayValue('Calle fiscal QA')).toHaveAttribute('name', 'dom_fiscal_calle');
    await user.click(screen.getByText('Datos societarios históricos'));
    for (const value of Object.values(historic)) expect(screen.getByText(value, { exact: true })).toBeVisible();
  });
  it('carga un lote, reintenta sólo documentos fallidos y conserva campos editados', async () => {
    mockApi({failUploadOnce:'segundo.pdf'});
    const user = userEvent.setup();
    renderPath('/comparecientes/party-1');
    const name = await screen.findByLabelText(/Nombre\(s\)/);
    await user.clear(name);
    await user.type(name, 'Cambio local QA');
    const input = screen.getByLabelText(/Arrastra archivos aquí/);
    await user.upload(input, [new File(['uno'], 'primero.pdf', {type:'application/pdf'}), new File(['dos'], 'segundo.pdf', {type:'application/pdf'})]);
    await user.click(await screen.findByRole('button', {name:'Reintentar archivos pendientes (1)'}));
    await waitFor(() => expect(screen.queryByRole('button', {name:/Reintentar archivos pendientes/})).not.toBeInTheDocument());
    const filenames = vi.mocked(fetch).mock.calls.filter(([url, init]) => String(url).endsWith('/party-1/documentos') && init?.method === 'POST')
      .map(([, init]) => ((init?.body as FormData).get('file') as File).name);
    expect(filenames).toEqual(['primero.pdf', 'segundo.pdf', 'segundo.pdf']);
    expect(name).toHaveValue('Cambio local QA');
  });
  it('muestra una etiqueta IA ambigua en el selector y no guarda hasta su revisión', async () => {
    mockApi(); const normalFetch = fetch;
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/comparecientes/party-1/extraer-ia')) return Promise.resolve(json({ success: true, data: {
        values: { sexo: 'M' }, proposals: { sexo: { valor: 'M', fuente: 'Foto.jpg', estado: 'PENDIENTE_CONFIRMACION' } },
      } }));
      return normalFetch(input, init);
    }));
    const user = userEvent.setup(); renderPath('/comparecientes/party-1');
    await user.click(await screen.findByRole('button', { name: 'Extraer información con IA' }));
    expect(await screen.findByRole('option', { name: 'M · por revisar' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: /^Sexo/ })).toHaveAttribute('aria-invalid', 'true');
    await user.click(screen.getByRole('button', { name: 'Guardar cambios' }));
    expect(await screen.findByText(/selecciona su valor correcto antes de guardar/)).toBeInTheDocument();
    expect(vi.mocked(fetch).mock.calls.some(([url, init]) => String(url).endsWith('/party-1') && init?.method === 'PATCH')).toBe(false);
  });
  it('también en alta nueva conserva una captura manual y pide resolver diferencias con la IA', async () => {
    mockApi(); const user = userEvent.setup(); renderPath('/comparecientes/nuevo');
    await screen.findByRole('heading', { name: 'Nuevo compareciente' });
    await user.type(screen.getByRole('textbox', { name: /^RFC/ }), 'QAFA900101QA1');
    await user.upload(screen.getByLabelText(/Arrastra archivos aquí/), new File(['pdf'], 'constancia.pdf', { type: 'application/pdf' }));
    const extract = screen.getByRole('button', { name: /^Extraer información con IA$/ });
    await waitFor(() => expect(extract).toBeEnabled()); await user.click(extract);
    expect(await screen.findByText('Diferencias con datos guardados')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: /^Tipo de identificación/ })).toHaveValue('PASAPORTE');
    expect(screen.getByRole('textbox', { name: /^RFC/ })).toHaveValue('QAFA900101QA1');
    await user.click(screen.getByRole('button', { name: /^Conservar actual$/ }));
    expect(screen.getByRole('textbox', { name: /^RFC/ })).toHaveValue('QAFA900101QA1');
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/confirmar'))).toBe(false);
  });
  it('reconsulta el maestro después del chat y conserva una edición local sin sobrescribirla',async()=>{
    mockApi();const normalFetch=fetch;let occupation='ORIGINAL QA';
    vi.stubGlobal('fetch',vi.fn((input:RequestInfo|URL,init?:RequestInit)=>{
      if(String(input).endsWith('/comparecientes/party-1')&&!init?.method) return Promise.resolve(json({success:true,data:{...detail,personaFisica:{...detail.personaFisica,ocupacion:occupation}}}));
      return normalFetch(input,init);
    }));
    renderPath('/comparecientes/party-1');expect(await screen.findByDisplayValue('ORIGINAL QA')).toBeInTheDocument();
    occupation='CONFIRMADO DESDE CHAT';
    act(()=>window.dispatchEvent(new CustomEvent('pravia:data-changed',{detail:{scope:'comparecientes'}})));
    const input=await screen.findByDisplayValue('CONFIRMADO DESDE CHAT');
    fireEvent.change(input,{target:{value:'BORRADOR LOCAL'}});occupation='OTRA SESIÓN';
    act(()=>window.dispatchEvent(new CustomEvent('pravia:data-changed',{detail:{scope:'comparecientes'}})));
    expect(screen.getByDisplayValue('BORRADOR LOCAL')).toBeInTheDocument();
    expect(await screen.findByText(/Conservamos tus cambios sin guardar/)).toBeInTheDocument();
  });
  it('distingue una extracción parcial y conserva los datos propuestos para revisión', async () => {
    mockApi(); const normalFetch = fetch;
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/comparecientes/party-1/extraer-ia')) return Promise.resolve(json({ success: true, data: {
        values: { ocupacion: 'ARQUITECTA' }, proposals: {}, errores: [{ nombre: 'INE sin leer.png', error: 'IA no disponible' }],
      } }));
      return normalFetch(input, init);
    }));
    const user = userEvent.setup(); renderPath('/comparecientes/party-1');
    await user.click(await screen.findByRole('button', { name: /Extraer información con IA/ }));
    expect(await screen.findByText('Extracción parcial: hay documentos sin analizar')).toBeInTheDocument();
    expect(screen.getByText('INE sin leer.png: IA no disponible')).toBeInTheDocument();
    expect(screen.getByDisplayValue('ARQUITECTA')).toBeInTheDocument();
    expect(vi.mocked(fetch).mock.calls.some(([, init]) => init?.method === 'PATCH')).toBe(false);
  });
  it('explica el bloqueo IA sin afirmar que los campos faltan en documentos no analizados', async () => {
    mockApi(); const normalFetch = fetch;
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/comparecientes/party-1/extraer-ia')) return Promise.resolve(json({ success: true, data: {
        values: { ocupacion: 'ARQUITECTA' }, proposals: {}, faltantes: ['nombre', 'rfc'],
        errores: [{ nombre: 'acta.pdf', code: 'AI_EXTERNAL_DISABLED', error: 'La IA está deshabilitada.' }],
      } }));
      return normalFetch(input, init);
    }));
    const user = userEvent.setup(); renderPath('/comparecientes/party-1');
    await user.click(await screen.findByRole('button', { name: /Extraer información con IA/ }));
    expect(await screen.findByText('Extracción parcial: IA no disponible para algunos documentos')).toBeInTheDocument();
    expect(screen.getByText('acta.pdf: La IA está deshabilitada.')).toBeInTheDocument();
    expect(screen.getByText(/No se puede concluir que estos datos falten/)).toBeInTheDocument();
    expect(screen.queryByText('Datos no encontrados')).not.toBeInTheDocument();
    expect(screen.getByDisplayValue('ARQUITECTA')).toBeInTheDocument();
  });
  it('conserva el regreso al expediente en una ficha maestra existente', async () => {
    mockApi(); renderPath('/comparecientes/party-1?fromExpediente=exp-1&fromSection=comparecientes');
    const back = await screen.findByRole('link', { name: 'Volver al expediente' });
    expect(back).toHaveAttribute('href', '/expedientes/exp-1#comparecientes');
  });
  beforeEach(()=>{vi.restoreAllMocks();window.localStorage.clear();vi.spyOn(HTMLCanvasElement.prototype,'getContext').mockReturnValue({} as CanvasRenderingContext2D);vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(()=>undefined);Object.defineProperty(URL,'createObjectURL',{configurable:true,value:vi.fn(()=>`blob:local-preview-${Math.random()}`)});Object.defineProperty(URL,'revokeObjectURL',{configurable:true,value:vi.fn()})});

  it('muestra únicamente Total, Personas físicas y Personas morales',async()=>{mockApi();renderPath('/comparecientes');expect(await screen.findByText('Total comparecientes')).toBeInTheDocument();expect(screen.getByText('Personas físicas')).toBeInTheDocument();expect(screen.getByText('Personas morales')).toBeInTheDocument();expect(screen.queryByText('Identidad verificada')).not.toBeInTheDocument();expect(screen.queryByText('Pendientes')).not.toBeInTheDocument();expect(screen.queryByText('Con observación')).not.toBeInTheDocument()});

  it('mantiene solo búsqueda, Tipo, Actualización y Orden',async()=>{mockApi();const user=userEvent.setup();renderPath('/comparecientes');await screen.findByLabelText('Vista de tarjetas de comparecientes');expect(screen.getByLabelText('Tipo de persona')).toBeInTheDocument();expect(screen.getByLabelText('Actualización')).toBeInTheDocument();expect(screen.getByLabelText('Ordenar')).toBeInTheDocument();expect(screen.queryByLabelText(/identidad/i)).not.toBeInTheDocument();expect(screen.queryByLabelText(/cumplimiento/i)).not.toBeInTheDocument();await user.type(screen.getByPlaceholderText(/Nombre, razón social/),'López');await user.selectOptions(screen.getByLabelText('Tipo de persona'),'FISICA');await waitFor(()=>expect(fetch).toHaveBeenCalledWith(expect.stringContaining('tipo_persona=FISICA'),expect.anything()))});

  it('comparte datos entre Tarjetas y Lista y conserva la preferencia',async()=>{mockApi();const user=userEvent.setup();renderPath('/comparecientes');const card=await screen.findByRole('link',{name:`Abrir ficha de ${row.nombre}`});expect(within(card).getByText('3')).toBeInTheDocument();expect(within(card).getByText('1 vinculado')).toBeInTheDocument();expect(screen.queryByText(/Verificada/)).not.toBeInTheDocument();await user.click(screen.getByRole('button',{name:'Lista'}));expect(await screen.findByRole('table')).toBeInTheDocument();expect(window.localStorage.getItem('pravia:comparecientes:view')).toBe('list')});

  it('abre alta como una sola superficie sin wizard ni tabs',async()=>{mockApi();renderPath('/comparecientes/nuevo');expect(await screen.findByRole('heading',{name:'Nuevo compareciente'})).toBeInTheDocument();expect(screen.getByRole('heading',{name:'Datos notariales'})).toBeInTheDocument();expect(screen.getByRole('heading',{name:'Documentación'})).toBeInTheDocument();expect(screen.getByRole('heading',{name:'Extracción con IA'})).toBeInTheDocument();expect(screen.queryByText('Siguiente')).not.toBeInTheDocument();expect(screen.queryByRole('tab')).not.toBeInTheDocument()});

  it('usa la misma superficie para existente y guarda edición directa',async()=>{mockApi();const user=userEvent.setup();renderPath('/comparecientes/party-1');expect(await screen.findByRole('heading',{name:row.nombre})).toBeInTheDocument();const occupation=screen.getByLabelText('Ocupación o profesión');await user.type(occupation,'Arquitecta');await user.click(screen.getByRole('button',{name:'Guardar cambios'}));await waitFor(()=>expect(vi.mocked(fetch).mock.calls.some(([url,init])=>String(url).endsWith('/comparecientes/party-1')&&init?.method==='PATCH')).toBe(true));expect(screen.queryByRole('button',{name:/Editar/})).not.toBeInTheDocument()});

  it('respeta read-only sin ocultar información',async()=>{mockApi({permissions:['comparecientes.read','documentos.read']});renderPath('/comparecientes/party-1');expect(await screen.findByText('Solo lectura')).toBeInTheDocument();expect(screen.getByLabelText(/Nombre\(s\)/)).toHaveAttribute('readonly');expect(screen.queryByRole('button',{name:'Guardar cambios'})).not.toBeInTheDocument()});

  it('carga sin metadata, previsualiza contenido PDF/imagen y ofrece descarga y eliminación confirmada',async()=>{mockApi();const user=userEvent.setup();renderPath('/comparecientes/party-1');await screen.findByRole('button',{name:'Previsualizar INE.pdf'});const input=screen.getByLabelText(/Arrastra archivos aquí/) as HTMLInputElement;await user.upload(input,new File(['pdf'],'nuevo.pdf',{type:'application/pdf'}));await waitFor(()=>expect(vi.mocked(fetch).mock.calls.some(([url,init])=>String(url).endsWith('/party-1/documentos')&&init?.method==='POST')).toBe(true));expect(screen.queryByLabelText(/categoría/i)).not.toBeInTheDocument();await user.click(screen.getByRole('button',{name:'Previsualizar INE.pdf'}));const canvas=await screen.findByLabelText('Página 1 de INE.pdf');await waitFor(()=>expect(canvas).toHaveAttribute('data-preview-loaded','true'));await user.click(screen.getByRole('button',{name:'Cerrar vista previa'}));await user.click(screen.getByRole('button',{name:'Previsualizar domicilio.png'}));const image=await screen.findByAltText('Vista previa de domicilio.png');expect(image).toHaveAttribute('src',expect.stringContaining('blob:local-preview-'));fireEvent.load(image);expect(image).toHaveAttribute('data-preview-loaded','true');await user.click(screen.getByRole('button',{name:'Cerrar vista previa'}));await user.click(screen.getByRole('button',{name:'Descargar INE.pdf'}));await waitFor(()=>expect(vi.mocked(fetch).mock.calls.some(([url])=>String(url).includes('/documentos/doc-1/descargar'))).toBe(true));await user.click(screen.getByRole('button',{name:'Eliminar INE.pdf'}));const dialog=screen.getByRole('alertdialog');expect(within(dialog).getByText(/conservará la trazabilidad/)).toBeInTheDocument();await user.click(within(dialog).getByRole('button',{name:'Eliminar documento'}));await waitFor(()=>expect(vi.mocked(fetch).mock.calls.some(([url,init])=>String(url).includes('/documentos/doc-1')&&init?.method==='DELETE')).toBe(true))});

  it('aplica propuesta IA al borrador sin guardarla automáticamente',async()=>{mockApi();const user=userEvent.setup();renderPath('/comparecientes/party-1');await screen.findByRole('button',{name:'Previsualizar INE.pdf'});await user.click(screen.getByRole('button',{name:'Extraer información con IA'}));expect(await screen.findByDisplayValue('ARQUITECTA')).toBeInTheDocument();expect(screen.getByText('Fuente: INE.pdf · Sugerido')).toBeInTheDocument();expect(vi.mocked(fetch).mock.calls.some(([url,init])=>String(url).endsWith('/party-1')&&init?.method==='PATCH')).toBe(false)});

  it('abre la fuente confirmada del correo en su página y retira el enlace al cambiar el valor', async () => {
    mockApi({ withSources: true });
    const user = userEvent.setup();
    Element.prototype.scrollIntoView = vi.fn();
    renderPath('/comparecientes/party-1');
    const source = await screen.findByRole('button', { name: 'Abrir fuente de Correo electrónico: INE.pdf, página 2' });
    expect(screen.getByText(/INE\.pdf.*p\. 2.*Validado/)).toBeInTheDocument();
    expect(screen.getByLabelText('Correo electrónico')).toHaveValue('maria@example.mx');
    source.focus();
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog', { name: 'INE.pdf' });
    expect(await within(dialog).findByText('2 / 2')).toBeInTheDocument();
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/documentos/doc-1/visualizar'), expect.anything());
    await user.keyboard('{Escape}');
    expect(source).toHaveFocus();
    await user.clear(screen.getByLabelText('Correo electrónico'));
    expect(source).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Abrir fuente de Correo electrónico/ })).not.toBeInTheDocument();
  });

  it('no ofrece abrir una fuente a quien no tiene permiso de documentos', async () => {
    mockApi({ withSources: true, permissions: ['comparecientes.read'] });
    renderPath('/comparecientes/party-1');
    expect(await screen.findByDisplayValue('maria@example.mx')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Abrir fuente de Correo electrónico/ })).not.toBeInTheDocument();
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).endsWith('/visualizar'))).toBe(false);
  });

  it('identifica una propuesta residencial de CSF y muestra ambos domicilios sin guardar automáticamente', async () => {
    mockApi();
    const mock = fetch;
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo|URL, init?: RequestInit) => {
      if (String(input).endsWith('/extraer-ia') && init?.method === 'POST') return json({ success:true, data:{
        values:{ dom_particular_localidad:'Tepic' }, proposals:{ dom_particular_localidad:{ valor:'Tepic', fuente:'CSF (domicilio fiscal)',
          fragmento:'Sugerencia PRAVIA: domicilio fiscal de la CSF propuesto como particular; confirma que corresponda.',
          confianza:'LECTURA_DUDOSA', estado:'PENDIENTE_CONFIRMACION' } },
        alertas:['Discrepancia de domicilio particular. CSF: Reforma 12. Anexo 3: Allende 99.'], faltantes:[],
      } });
      return mock(input, init);
    }));
    const user = userEvent.setup();
    renderPath('/comparecientes/party-1');
    await user.click(await screen.findByRole('button', { name:'Extraer información con IA' }));
    expect(await screen.findByText(/Fuente: CSF \(domicilio fiscal\).*Sugerido/)).toBeVisible();
    expect(screen.getByText(/Discrepancia.*Reforma 12.*Allende 99/)).toBeVisible();
    expect(vi.mocked(fetch).mock.calls.some(([url,init]) => String(url).endsWith('/party-1') && init?.method === 'PATCH')).toBe(false);
  });
  it('muestra la autoridad sugerida con su fuente y permite corregirla sin escribir en la ficha', async () => {
    mockApi();
    const fetchDefault = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation((input, init) => String(input).endsWith('/comparecientes/party-1/extraer-ia') && init?.method === 'POST'
      ? Promise.resolve(json({ success: true, data: { values: { autoridad_emisora: 'Instituto Nacional Electoral' }, proposals: {
        autoridad_emisora: { valor: 'Instituto Nacional Electoral', fuente: 'INE.pdf', pagina: 1, estado: 'PENDIENTE_CONFIRMACION', confianza: 'LECTURA_DUDOSA', fragmento: 'Regla PRAVIA de autoridad: sugerencia por tipo.' },
      } } })) : fetchDefault(input, init));
    const user = userEvent.setup();
    renderPath('/comparecientes/party-1');
    await user.click(await screen.findByRole('button', { name: 'Extraer información con IA' }));
    const field = await screen.findByDisplayValue('Instituto Nacional Electoral');
    expect(screen.getByText(/Fuente: INE.pdf.*Autoridad sugerida por tipo y país emisor/)).toBeInTheDocument();
    await user.clear(field);
    await user.type(field, 'Autoridad revisada QA');
    expect(field).toHaveValue('Autoridad revisada QA');
    expect(vi.mocked(fetch).mock.calls.some(([url, init]) => String(url).endsWith('/party-1') && init?.method === 'PATCH')).toBe(false);
  });

  it('separa CIC y OCR, conserva IDMEX y no selecciona automáticamente cuando existen ambos',async()=>{mockApi();const user=userEvent.setup();renderPath('/comparecientes/party-1');await screen.findByRole('button',{name:'Previsualizar INE.pdf'});await user.click(screen.getByRole('button',{name:'Extraer información con IA'}));const cic=await screen.findByLabelText(/CIC: IDMEX183657717/);const ocr=screen.getByLabelText(/OCR: 0747116375842/);expect(cic).not.toBeChecked();expect(ocr).not.toBeChecked();await user.click(cic);expect(screen.getByLabelText('Folio')).toHaveValue('IDMEX183657717');await user.click(ocr);expect(screen.getByLabelText('Folio')).toHaveValue('0747116375842')});

  it('distingue documentos vigentes e históricos y permite reclasificarlos',async()=>{mockApi();const user=userEvent.setup();renderPath('/comparecientes/party-1');await screen.findByRole('button',{name:'Previsualizar INE.pdf'});expect(screen.getByText('Histórico · 12 KB')).toBeInTheDocument();await user.click(screen.getByRole('button',{name:'Pasar a histórico INE.pdf'}));await waitFor(()=>expect(vi.mocked(fetch).mock.calls.some(([url,init])=>String(url).endsWith('/documentos/doc-1/vigencia')&&init?.method==='PATCH')).toBe(true))});

  it('adapta el mismo formulario a Persona moral sin campos de identidad personal',async()=>{mockApi();const user=userEvent.setup();renderPath('/comparecientes/nuevo');await user.click(await screen.findByRole('button',{name:'Persona moral'}));expect(screen.getByLabelText('Razón social *')).toBeInTheDocument();expect(screen.getByRole('heading',{name:'Domicilio social'})).toBeInTheDocument();expect(screen.getByRole('heading',{name:'Domicilio fiscal'})).toBeInTheDocument();expect(screen.queryByRole('heading',{name:'Domicilio particular'})).not.toBeInTheDocument();expect(screen.queryByLabelText('CURP')).not.toBeInTheDocument()});

  it('muestra estados vacío y error humanos',async()=>{mockApi({empty:true});const first=renderPath('/comparecientes');expect(await screen.findByText('No hay comparecientes.')).toBeInTheDocument();first.unmount();mockApi({fail:true});renderPath('/comparecientes');expect(await screen.findByText('No pudimos cargar los comparecientes.')).toBeInTheDocument()});
});

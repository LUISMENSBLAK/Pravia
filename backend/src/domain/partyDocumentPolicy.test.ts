import { describe, expect, it } from 'vitest';
import { consolidatePartyDocuments, partyDocumentSources, partySupplementalReaderKind, proposePartyAddresses, readBirthCertificateDate, readBirthCertificateName, resolvePartyAddresses } from './partyDocumentPolicy';
import type { ExtractionField } from './documentExtraction';
import { mrzCheckDigit } from './machineReadableIdentity';

const documents = [
  ['ine', 'Identificación INE.jpg'], ['pass', 'Pasaporte.pdf'], ['curp','scan.pdf'], ['csf','02 CSF.pdf'],
  ['birth','Acta de nacimiento.pdf'], ['marriage','Acta de matrimonio.pdf'], ['general','Anexo 3.docx'], ['cd','Recibo CFE.pdf'],
].map(([documentoId, nombreOriginal]) => ({ documentoId, nombreOriginal }));
const classifications = [{ documento_id: 'curp', tipo_documental: 'CURP' }, { documento_id: 'unselected', tipo_documental: 'INE' }];
const sources = partyDocumentSources(documents, classifications);
const f = (documento_id: string, campo: string, valor: string, fragmento?: string): ExtractionField => ({ documento_id, campo, valor, confianza: 'LECTURA_CLARA', pagina: 1, fragmento });
const name = (id: string, given: string, last: string, maternal?: string) => [f(id, 'nombre', given), f(id, 'apellido_paterno', last), ...(maternal ? [f(id, 'apellido_materno', maternal)] : [])];

describe('Comparecientes: reglas documentales', () => {
  it('no atribuye estatutos a una CSF ni acepta un sentido contrario al de la cláusula',()=>{
    const src=partyDocumentSources([...documents,{documentoId:'esc',nombreOriginal:'Acta constitutiva.pdf'}]);
    const field='admision_extranjeros';
    const clause='CLÁUSULA DE EXCLUSIÓN DE EXTRANJEROS';
    expect(consolidatePartyDocuments([f('esc',field,'SIN_ADMISION',clause)],src,'MORAL').values[field]).toBe('SIN_ADMISION');
    for(const x of [f('esc',field,'CON_ADMISION',clause),f('csf',field,'SIN_ADMISION',clause),f('esc',field,'CON_ADMISION')]){
      const result=consolidatePartyDocuments([x],src,'MORAL');expect(result.values[field]).toBeUndefined();expect(result.reviewWarnings.length).toBeGreaterThan(0);
    }
  });
  it('una lectura inequívoca prevalece sobre un archivo mal nombrado, sin confundir detección con selección manual', () => {
    const original = {documentoId:'x',nombreOriginal:'CSF.pdf',tipoDocumento:'OTROS'};
    const detected = {documento_id:'x',tipo_documental:'COMPROBANTE DE DOMICILIO'};
    expect(partyDocumentSources([original],[detected]).get('x')).toEqual({kind:'ADDRESS',name:'CSF.pdf'});
    expect(partyDocumentSources([original],[detected,{documento_id:'x',tipo_documental:'INE'}]).has('x')).toBe(false);
  });
  it('sólo separa los apellidos del acta cuando están en columnas de la persona registrada', () => {
    const header = 'Acta de nacimiento\nDatos de la persona registrada\n';
    const labels = '\nNombre(s)     Primer Apellido     Segundo Apellido';
    expect(readBirthCertificateName(`${header}Elisa María      De la Torre       Prueba${labels}`)).toEqual({ nombre: 'Elisa María', apellido_paterno: 'De la Torre', apellido_materno: 'Prueba' });
    expect(readBirthCertificateName(`${header}Elisa María De la Torre Prueba${labels}`)).toBeUndefined();
    expect(readBirthCertificateName(`${header}Elisa María      De la Torre${labels}`)).toBeUndefined();
    expect(readBirthCertificateName(`${header}Datos de filiación\nElisa María      De la Torre       Prueba${labels}`)).toBeUndefined();
  });
  it('separa domicilio social y fiscal y no mueve la dirección ni el RFC del representante a la sociedad', () => {
    const sources = partyDocumentSources([
      { documentoId: 'company', nombreOriginal: 'CSF sociedad.pdf' },
      { documentoId: 'rep', nombreOriginal: 'CSF representante.pdf' },
      { documentoId: 'receipt', nombreOriginal: 'recibo.pdf', tipoDocumento: 'COMPROBANTE_DOMICILIO' },
    ]);
    const consolidated = consolidatePartyDocuments([
      f('company', 'razon_social', 'SOCIEDAD QA'), f('company', 'rfc', 'SOC260101AA1'),
      f('rep', 'rfc', 'PERE900101AA1'), f('rep', 'nombre', 'Persona'),
      f('receipt', 'dom_fiscal_calle', 'IGNORAR LECTURA IMPROPIA'),
    ], sources, 'MORAL');
    expect(consolidated.values).toEqual({ razon_social: 'SOCIEDAD QA', rfc: 'SOC260101AA1' });
    expect(consolidated.excludedDocumentIds).toEqual(['rep']);
    const addresses = [
      { documento_id: 'company', fuente: 'CSF sociedad.pdf', titular_literal: 'SOCIEDAD QA', tipo_sugerido: 'FISCAL', calle: 'Calle fiscal', pagina: 2 },
      { documento_id: 'rep', fuente: 'CSF representante.pdf', titular_literal: 'PERSONA TITULAR', tipo_sugerido: 'FISCAL', calle: 'Domicilio del representante' },
      { documento_id: 'receipt', fuente: 'recibo.pdf', tipo_sugerido: 'COMPROBADO', calle: 'Calle social' },
    ];
    const proposal = proposePartyAddresses(addresses, sources, false, false, 'SOCIEDAD QA', 'MORAL');
    expect(proposal).toEqual([
      expect.objectContaining({ campo: 'dom_social_calle', valor: 'Calle social', documento_id: 'receipt', confianza: 'LECTURA_DUDOSA' }),
      expect.objectContaining({ campo: 'dom_fiscal_calle', valor: 'Calle fiscal', documento_id: 'company', pagina: 2 }),
    ]);
    expect(proposePartyAddresses(addresses.slice(2), sources, false, false, 'SOCIEDAD QA', 'MORAL').map(field => field.campo)).toEqual(['dom_social_calle']);
  });
  it('propone la CSF como social sólo si no hay comprobante separado y pide revisión', () => {
    const document = { documentoId: 'csf', nombreOriginal: 'CSF sociedad.pdf' };
    const address = { documento_id: 'csf', fuente: document.nombreOriginal, tipo_sugerido: 'FISCAL', calle: 'Calle fiscal' };
    const proposal = proposePartyAddresses([address], partyDocumentSources([document]), false, false, 'SOCIEDAD QA', 'MORAL');
    expect(proposal.find(field => field.campo === 'dom_social_calle')).toMatchObject({ confianza: 'LECTURA_DUDOSA', fragmento: expect.stringContaining('confirma') });
    const sources = partyDocumentSources([document, { documentoId: 'other', nombreOriginal: 'Comprobante domicilio.pdf' }]);
    expect(proposePartyAddresses([address], sources, false, false, 'SOCIEDAD QA', 'MORAL').map(field => field.campo)).toEqual(['dom_fiscal_calle']);
    expect(proposePartyAddresses([address], sources, true, false, 'SOCIEDAD QA', 'MORAL')).toEqual([]);
  });
  it('M rotulada en INE es mujer, no el código masculino de un pasaporte', () => {
    expect(consolidatePartyDocuments([f('ine','sexo','M','SEXO M')],sources).values.sexo).toBe('FEMENINO');
    expect(consolidatePartyDocuments([f('ine','sexo','H','SEXO H')],sources).values.sexo).toBe('MASCULINO');
    expect(consolidatePartyDocuments([f('pass','sexo','M','Sex M')],sources).values.sexo).toBeUndefined();
  });
  it('prioriza el comprobante clasificado por el usuario aunque no esté a nombre del compareciente, sin atribuirle su titular', () => {
    const classified = partyDocumentSources([
      { documentoId: 'cd', nombreOriginal: 'archivo.pdf', tipoDocumento: 'COMPROBANTE_DOMICILIO' },
      { documentoId: 'general', nombreOriginal: 'Anexo 3.docx' },
      { documentoId: 'csf', nombreOriginal: 'CSF.pdf' },
    ]);
    const fields = proposePartyAddresses([
      { documento_id: 'cd', fuente: 'archivo.pdf', tipo_sugerido: 'PARTICULAR', titular_confirmado: false, titular_literal: 'OTRA PERSONA',
        calle: 'Calle del comprobante', numero_exterior: '15', codigo_postal: '63735', pagina: 2, fragmento: 'Calle del comprobante 15', confianza: 'LECTURA_CLARA' },
      { documento_id: 'general', fuente: 'Anexo 3.docx', tipo_sugerido: 'PARTICULAR', calle: 'Domicilio antiguo' },
      { documento_id: 'csf', fuente: 'CSF.pdf', tipo_sugerido: 'FISCAL', calle: 'Domicilio fiscal' },
    ], classified, false, false, 'PERSONA DE PRUEBA');
    expect(fields.find(field => field.campo === 'dom_particular_calle')).toMatchObject({
      valor: 'Calle del comprobante', documento_id: 'cd', pagina: 2, confianza: 'LECTURA_DUDOSA',
    });
    expect(fields.find(field => field.campo === 'dom_fiscal_calle')).toMatchObject({ valor: 'Domicilio fiscal', documento_id: 'csf' });
    expect(fields.some(field => /titular|nombre/.test(field.campo))).toBe(false);
    expect(proposePartyAddresses([], classified, false)).toEqual([]);
    expect(proposePartyAddresses([{ documento_id: 'cd', fuente: 'archivo.pdf', tipo_sugerido: 'PARTICULAR', calle: 'Calle', confianza: 'LECTURA_DEFICIENTE' }], classified, false)).toEqual([]);
  });
  it('dos comprobantes explícitos contradictorios no se combinan ni se resuelven por orden de carga', () => {
    const documents = ['a', 'b'].map(documentoId => ({ documentoId, nombreOriginal: `${documentoId}.pdf`, tipoDocumento: 'COMPROBANTE_DOMICILIO' }));
    const sources = partyDocumentSources(documents);
    const addresses = documents.map((document, i) => ({ documento_id: document.documentoId, fuente: document.nombreOriginal, tipo_sugerido: 'PARTICULAR', calle: i ? 'Segunda calle' : 'Primera calle' }));
    expect(proposePartyAddresses(addresses, sources, false).filter(field => field.campo.startsWith('dom_particular'))).toEqual([]);
    expect(proposePartyAddresses(addresses.reverse(), sources, false).filter(field => field.campo.startsWith('dom_particular'))).toEqual([]);
  });
  it('prefiere el comprobante del titular a uno de otra persona y no mezcla sus direcciones', () => {
    const docs = [
      { documentoId: 'other', nombreOriginal: 'CFE ajeno.pdf', tipoDocumento: 'COMPROBANTE_DOMICILIO' },
      { documentoId: 'own', nombreOriginal: 'CFE del titular.pdf', tipoDocumento: 'COMPROBANTE_DOMICILIO' },
      { documentoId: 'old', nombreOriginal: 'Anexo 3.docx' },
      { documentoId: 'tax', nombreOriginal: 'CSF.pdf' },
    ];
    const addresses = [
      { documento_id: 'other', fuente: 'CFE ajeno.pdf', tipo_sugerido: 'COMPROBADO', titular_confirmado: false, titular_literal: 'OTRA PERSONA',
        calle: 'Calle del tercero', numero_exterior: '57', codigo_postal: '63001' },
      { documento_id: 'own', fuente: 'CFE del titular.pdf', tipo_sugerido: 'COMPROBADO', titular_confirmado: true, titular_literal: 'MUESTRA PRUEBA ELENA',
        calle: 'Calle del titular', codigo_postal: '63002', pagina: 2 },
      { documento_id: 'old', fuente: 'Anexo 3.docx', tipo_sugerido: 'PARTICULAR', calle: 'Calle anterior', numero_exterior: '12' },
      { documento_id: 'tax', fuente: 'CSF.pdf', tipo_sugerido: 'FISCAL', calle: 'Calle fiscal', numero_exterior: '36' },
    ];
    for (const order of [addresses, [...addresses].reverse()]) {
      const source = partyDocumentSources(docs);
      const fields = proposePartyAddresses(order, source, false, false, 'ELENA MUESTRA PRUEBA');
      expect(fields.filter(field => field.campo.startsWith('dom_particular_'))).toEqual([
        expect.objectContaining({ campo: 'dom_particular_calle', valor: 'Calle del titular', documento_id: 'own', pagina: 2 }),
        expect.objectContaining({ campo: 'dom_particular_codigo_postal', valor: '63002', documento_id: 'own', pagina: 2 }),
      ]);
      expect(fields.find(field => field.campo === 'dom_fiscal_calle')).toMatchObject({ documento_id: 'tax', valor: 'Calle fiscal' });
    }
  });
  it('corrobora un apellido faltante con dos tipos de fuente y deja de marcar el nombre completo como alias', () => {
    const fields = [...name('pass','Mónica','Prueba'), ...name('birth','Mónica','Prueba','Muestra'), ...name('curp','Mónica','Prueba','Muestra'), ...name('general','Mónica','Prueba','Muestra'), f('general','estado_civil','SOLTERA')];
    const result = consolidatePartyDocuments(fields,sources);
    expect(result.values).toMatchObject({ apellido_materno:'Muestra', estado_civil:'SOLTERO' });
    expect(result.values.aliases).toBeUndefined();
    expect(consolidatePartyDocuments(fields.filter(field => field.documento_id !== 'birth'),sources).values.apellido_materno).toBeUndefined();
  });
  it('un apellido omitido no convierte automáticamente la lectura más completa en un alias', () => {
    const result = consolidatePartyDocuments([...name('pass', 'ELENA', 'PRUEBA'), ...name('curp', 'ELENA', 'PRUEBA', 'MUESTRA')], sources);
    expect(result.values.nombre).toBe('ELENA');
    expect(result.values.apellido_materno).toBeUndefined();
    expect(result.values.aliases).toBeUndefined();
    expect(result.reviewWarnings.join(' ')).toContain('apellido');
    const differentSpelling = consolidatePartyDocuments([...name('pass', 'ELENA', 'PRUEBA'), ...name('curp', 'ELENA', 'PRUEVA', 'MUESTRA')], sources);
    expect(differentSpelling.values.aliases).toBe('ELENA PRUEVA MUESTRA');
  });
  it('elige el lector para lotes cargados todos como Identificación sin sustituir el tipo explícito', () => {
    const files = ['Acta de nacimiento.pdf','Anexo 3.docx','Recibo CFE.pdf','CSF-Prueba.pdf','CURP Prueba.pdf','Pasaporte.pdf','credencial INE.jpg'];
    expect(files.map(file => partySupplementalReaderKind('IDENTIFICACION', file))).toEqual(['OTRO','OTRO','OTRO','CONSTANCIA_FISCAL','CURP','PASAPORTE','IDENTIFICACION']);
    expect(partySupplementalReaderKind('CURP', 'archivo llamado pasaporte.pdf')).toBe('CURP');
    expect(partySupplementalReaderKind('IDENTIFICACION', 'Escaneo 1.pdf')).toBe('IDENTIFICACION');
    expect(partySupplementalReaderKind('INE', 'Escaneo 1.pdf')).toBe('IDENTIFICACION');
    expect(files.map(file => partySupplementalReaderKind('OTROS', file))).toEqual(files.map(file => partySupplementalReaderKind('OTRO', file)));
  });
  it('coteja la fecha rotulada del acta escaneada y no la confunde con el registro o la filiación', () => {
    const start = 'Acta de nacimiento\nFecha de registro: 03/04/1994\nDatos de la persona registrada\nMónica Prueba\n';
    const good = `${start}Mujer 01/04/1994\nSexo: Fecha de nacimiento: Lugar de nacimiento:\nDatos de filiación\nFecha de nacimiento: 12/01/1972`;
    const found = readBirthCertificateDate(good);
    expect(found?.value).toBe('1994-04-01');
    expect(readBirthCertificateDate(good.replace('01/04/1994', '31/04/1994'))).toBeUndefined();
    expect(readBirthCertificateDate(good.replace('Sexo:', 'Fecha de registro: 03/04/1994 Sexo:'))).toBeUndefined();
    const read = { ...f('birth','fecha_nacimiento',found!.value,found!.fragmento), confianza:'LECTURA_DUDOSA' as const, verificacion_local:'BIRTH_DATE_LABEL' as const };
    const fields = [...name('ine','Mónica','Prueba'), ...name('birth','Mónica','Prueba'), read];
    expect(consolidatePartyDocuments([...fields,f('ine','fecha_nacimiento','1994-04-01')],sources).proposals.fecha_nacimiento.documento_id).toBe('birth');
    const conflict = consolidatePartyDocuments([...fields,f('ine','fecha_nacimiento','1994-04-02')],sources);
    expect(conflict.proposals.fecha_nacimiento.documento_id).toBe('ine');
    expect(conflict.reviewWarnings).toHaveLength(1);
  });
  it('toma un solo nombre de INE y conserva una variante de CSF como alias, sin sumar un segundo apellido', () => {
    const result = consolidatePartyDocuments([...name('csf','Pedro','Sanches','Uribe'), ...name('ine','Pedro','Sánchez'), f('unselected','nombre','Ajeno'), f('general','pep_estado','NO')], sources);
    expect(result.values).toEqual({ nombre: 'Pedro', apellido_paterno: 'Sánchez', aliases: 'Pedro Sanches Uribe' });
    expect(result.proposals.aliases.fuentes[0]).toMatchObject({ documento_id: 'csf', pagina: 1 });
    expect(result.proposals.nombre.documento_id).toBe('ine');
  });
  it('no propone un nombre combinado cuando identificación y pasaporte identifican personas distintas', () => {
    const result = consolidatePartyDocuments([...name('pass','Jorge','Rojo'), ...name('ine','Pedro','Sánchez'), f('general','telefono','5550001234')], sources);
    expect(result.values).toEqual({});
    expect(result.proposals.nombre_completo.estado).toBe('EN_CONFLICTO');
  });
  it('no convierte el nombre totalmente ajeno de una constancia en un alias', () => {
    const result = consolidatePartyDocuments([...name('ine','Pedro','Sánchez'), ...name('csf','Marta','Muñoz')], sources);
    expect(result.values).toEqual({});
    expect(result.proposals.nombre_completo.alternativas.map((item: { valor: string }) => item.valor)).toEqual(['Pedro Sánchez','Marta Muñoz']);
  });
  it('no convierte variaciones de acentos en aliases y usa CURP reconocida por contenido antes que CSF', () => {
    const result = consolidatePartyDocuments([...name('curp','Pedro','Sánchez'), ...name('csf','PEDRO','SANCHEZ')], sources);
    expect(result.values).toEqual({nombre:'Pedro', apellido_paterno:'Sánchez'});
    expect(result.proposals.nombre.documento_id).toBe('curp');
  });
  it('aplica las prioridades de los demás campos y no infiere estado civil ni régimen', () => {
    const result = consolidatePartyDocuments([f('ine','rfc','QAFA010101QA1'),f('csf','rfc','QAFA010101QA2'),f('ine','fecha_nacimiento','10/5/1992'),f('birth','fecha_nacimiento','1992-05-11'),f('birth','lugar_nacimiento','Tepic'),f('general','lugar_nacimiento','Xalisco'),f('general','escolaridad','Licenciatura'),f('general','email','qa@pravia.test'),f('csf','giro','Comercio'),f('marriage','estado_civil','CASADA'),f('general','regimen_matrimonial','Separación de bienes')],sources);
    expect(result.values).toMatchObject({ rfc:'QAFA010101QA2', fecha_nacimiento:'1992-05-11', lugar_nacimiento:'Tepic', escolaridad:'Licenciatura', correo:'qa@pravia.test', estado_civil:'CASADO' });
    expect(result.values).not.toHaveProperty('regimen_matrimonial');
  });
  it('no bloquea el nombre ni los datos cotejados por una CURP secundaria dudosa', () => {
    const data = [...name('pass','Elisa','Prueba','Ficticia'), ...name('csf','Elisa','Prueba','Ficticia'), f('curp','curp','GARA900101HDFRBC77'),
      { ...f('csf','curp','GARA900101HDFRBC78'), confianza:'LECTURA_DUDOSA' as const }, f('csf','rfc','QAFA010101QA1')];
    const result = consolidatePartyDocuments(data,sources);
    expect(result.values).toMatchObject({ nombre:'Elisa', curp:'GARA900101HDFRBC77', rfc:'QAFA010101QA1' });
    expect(result.excludedDocumentIds).toEqual([]);
    expect(result.reviewWarnings).toHaveLength(1);
    expect(result.proposals.nombre_completo).toBeUndefined();
    const corroborated = consolidatePartyDocuments([...data, f('csf','curp','GARA900101HDFRBC78')],sources);
    expect(corroborated.values).toEqual({});
    expect(corroborated.proposals.nombre_completo.estado).toBe('EN_CONFLICTO');
  });
  it('aísla la fuente dudosa completa si el titular de ésta no se pudo cotejar', () => {
    const data = [...name('pass','Elisa','Prueba'), f('curp','curp','GARA900101HDFRBC77'),
      { ...f('csf','curp','GARA900101HDFRBC78'), confianza:'LECTURA_DUDOSA' as const }, f('csf','rfc','QAFA010101QA1')];
    const result = consolidatePartyDocuments(data,sources);
    expect(result.values).toMatchObject({ nombre:'Elisa', curp:'GARA900101HDFRBC77' });
    expect(result.values.rfc).toBeUndefined();
    expect(result.excludedDocumentIds).toEqual(['csf']);
    const linked = consolidatePartyDocuments([...data,...name('general','Elisa','Prueba'),f('general','rfc','QAFA010101QA1')],sources);
    expect(linked.proposals.rfc.documento_id).toBe('csf');
    expect(linked.excludedDocumentIds).toEqual([]);
    const duplicate = { ...f('pass','nombre','Elisa'), confianza:'LECTURA_DUDOSA' as const };
    const reread = consolidatePartyDocuments([...data,duplicate,...name('general','Elisa','Prueba'),f('general','rfc','QAFA010101QA1')],sources);
    expect(reread.proposals.rfc.documento_id).toBe('csf');
    expect(reread.excludedDocumentIds).toEqual([]);
  });
  it('usa el folio del MRZ cotejado frente a variantes dudosas, sin ocultar un conflicto claro', () => {
    const checked = { ...f('pass','folio_identificacion','Z12345678'), verificacion_local:'MRZ_TD3' as const };
    const other = { ...f('pass','folio_identificacion','Z123456789'), confianza:'LECTURA_DUDOSA' as const };
    const readings = [...name('pass','Elisa','Prueba'), checked, other, f('pass','nacionalidad','MEX'), f('general','nacionalidad','Mexicana')];
    expect(consolidatePartyDocuments(readings,sources).values).toMatchObject({ folio_identificacion:'Z12345678', nacionalidad:'MEXICANA' });
    expect(consolidatePartyDocuments([...readings,f('pass','folio_identificacion','Z12345679')],sources).proposals.folio_identificacion.estado).toBe('EN_CONFLICTO');
  });
  it('coteja el primer carácter con un folio alfanumérico del mismo titular y nunca propone la lectura parcial', () => {
    const ambiguous = { ...f('pass','folio_identificacion','12345678'), confianza:'LECTURA_DUDOSA' as const, verificacion_local:'MRZ_TD3_AMBIGUO' as const, mrz_control:String(mrzCheckDigit('Z12345678')) };
    const passport = [...name('pass','Elisa','Prueba'), ambiguous];
    expect(consolidatePartyDocuments(passport,sources).values.folio_identificacion).toBeUndefined();
    const linked = [...passport, ...name('general','Elisa','Prueba'), f('general','tipo_identificacion','PASAPORTE'), f('general','folio_identificacion','Z12345678')];
    expect(consolidatePartyDocuments(linked,sources).values.folio_identificacion).toBe('Z12345678');
    expect(consolidatePartyDocuments(linked.filter(field => !(field.documento_id === 'general' && field.campo === 'tipo_identificacion')),sources).values.folio_identificacion).toBeUndefined();
  });
  it('aplica la convención sólo con evidencia rotulada de INE y conserva fechas completas de pasaporte', () => {
    const data = consolidatePartyDocuments([f('ine','fecha_expedicion_identificacion','2026','EMISIÓN 2026'),f('ine','fecha_vencimiento_identificacion','2036','VIGENCIA 2036')],sources);
    expect(data.values).toMatchObject({ fecha_vencimiento_identificacion:'2036-12-31' });
    expect(data.proposals.fecha_expedicion_identificacion).toBeUndefined();
    expect(consolidatePartyDocuments([f('ine','fecha_expedicion_identificacion','2023','VIGENCIA 2023-2033'),f('ine','fecha_vencimiento_identificacion','2033','VIGENCIA 2023-2033')],sources).values).toMatchObject({ fecha_vencimiento_identificacion:'2033-12-31' });
    expect(consolidatePartyDocuments([f('ine','fecha_expedicion_identificacion','2026','AÑO DE REGISTRO 2026')],sources).values).toEqual({});
    expect(consolidatePartyDocuments([f('pass','fecha_vencimiento_identificacion','15/10/2036')],sources).values).toEqual({ fecha_vencimiento_identificacion:'2036-10-15' });
    expect(consolidatePartyDocuments([f('pass','fecha_vencimiento_identificacion','2036','VIGENCIA 2036')],sources).values).toEqual({});
  });
  it('propone la autoridad conforme a tipo y país acreditados sin confundir nacionalidad ni reemplazar la autoridad literal', () => {
    const type = f('pass', 'tipo_identificacion', 'PASAPORTE', 'PASAPORTE');
    const mexico = f('pass', 'pais_emisor', 'MEX', 'País emisor MEX');
    const foreign = f('pass', 'pais_emisor', 'Estados Unidos de América', 'País emisor Estados Unidos de América');
    expect(consolidatePartyDocuments([type, mexico], sources)).toMatchObject({
      values: { autoridad_emisora: 'Secretaría de Relaciones Exteriores' },
      proposals: { autoridad_emisora: { documento_id: 'pass', pagina: 1, confianza: 'LECTURA_DUDOSA', fragmento: expect.stringContaining('Regla PRAVIA de autoridad:') } },
    });
    expect(consolidatePartyDocuments([type, foreign], sources).values.autoridad_emisora).toBe('Gobierno de Estados Unidos de América');
    expect(consolidatePartyDocuments([type, f('pass', 'nacionalidad', 'mexicana')], sources).values.autoridad_emisora).toBeUndefined();
    expect(consolidatePartyDocuments([type, f('pass', 'pais_emisor', 'USA')], sources).values.autoridad_emisora).toBeUndefined();
    expect(consolidatePartyDocuments([type, mexico, foreign], sources).values.autoridad_emisora).toBeUndefined();
    expect(consolidatePartyDocuments([type, mexico, f('pass', 'autoridad_emisora', 'Autoridad literal')], sources).values.autoridad_emisora).toBe('Autoridad literal');
    expect(consolidatePartyDocuments([f('ine', 'tipo_identificacion', 'INE')], sources).values.autoridad_emisora).toBe('Instituto Nacional Electoral');
    expect(consolidatePartyDocuments([f('ine', 'tipo_identificacion', 'INE'), type, mexico], sources).values.autoridad_emisora).toBeUndefined();
  });
  it('propone las fechas de INE desde un rango rotulado sin campos fecha y no completa rangos contradictorios', () => {
    const validity = f('ine','vigencia_ine','2023-2033','VIGENCIA 2023-2033');
    expect(consolidatePartyDocuments([validity],sources).values).toMatchObject({ fecha_vencimiento_identificacion:'2033-12-31' });
    expect(consolidatePartyDocuments([validity, f('ine','fecha_expedicion_identificacion','1999','AÑO DE REGISTRO 1999')],sources).values.fecha_expedicion_identificacion).toBeUndefined();
    expect(consolidatePartyDocuments([validity, f('ine','vigencia_ine','2021-2031','VIGENCIA 2021-2031')],sources).values.fecha_expedicion_identificacion).toBeUndefined();
    expect(consolidatePartyDocuments([{...validity,documento_id:'pass'}],sources).values.fecha_expedicion_identificacion).toBeUndefined();
  });
  it('no propone fechas aunque un proveedor entregue fechas separadas junto con rangos incompatibles', () => {
    const inputs = [f('ine', 'fecha_expedicion_identificacion', '2026', 'EMISIÓN 2026'),
      f('ine', 'fecha_vencimiento_identificacion', '2036', 'VIGENCIA 2026–2036'),
      f('ine', 'vigencia_ine', '2027–2037', 'VIGENCIA 2027–2037')];
    const conflict = consolidatePartyDocuments(inputs, sources);
    expect(conflict.values.fecha_expedicion_identificacion).toBeUndefined();
    expect(conflict.values.fecha_vencimiento_identificacion).toBeUndefined();
    expect(conflict.reviewWarnings).toEqual([expect.stringContaining('intervalos de vigencia distintos')]);
    const mismatch = consolidatePartyDocuments([f('ine', 'fecha_expedicion_identificacion', '2025', 'EMISIÓN 2025'), inputs[1]], sources);
    expect(mismatch.values.fecha_expedicion_identificacion).toBeUndefined();
    expect(mismatch.values.fecha_vencimiento_identificacion).toBeUndefined();
    expect(mismatch.reviewWarnings).toEqual([expect.stringContaining('no coincide con los años de vigencia')]);
  });
  it('prioriza comprobante del titular, no mezcla domicilios y usa respaldo fiscal sólo sin CSF', () => {
    const base = { fuente: 'qa', calle: 'Agua', codigo_postal: '63000' };
    const list = [{ ...base, documento_id:'cd', tipo_sugerido:'COMPROBADO', titular_confirmado:false }, { ...base, calle:'Fiscal', documento_id:'csf', tipo_sugerido:'FISCAL', colonia:'Fiscal' }, { ...base, calle:'Declarada', documento_id:'general', tipo_sugerido:'DECLARADO' }, { ...base, calle:'INE parcial', documento_id:'ine', tipo_sugerido:'IDENTIFICACION' }];
    const proposed = resolvePartyAddresses(list, sources, false);
    expect(proposed.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ campo:'dom_particular_calle', valor:'Fiscal', fuente:'CSF (domicilio fiscal)', confianza:'LECTURA_DUDOSA', documento_id:'csf' }),
      expect.objectContaining({ campo:'dom_fiscal_colonia', valor:'Fiscal', fuente:'02 CSF.pdf' }),
    ]));
    expect(proposed.observations).toEqual([expect.stringMatching(/Discrepancia.*CSF \(domicilio fiscal\).*02 CSF\.pdf.*Calle: Fiscal.*Anexo 3\.docx.*Calle: Declarada/)]);
    const noCsf = partyDocumentSources(documents.filter(doc => doc.documentoId !== 'csf'));
    const partial = [{ ...list[0], titular_confirmado: true, titular_literal:'PRUEBA MÓNICA' }, ...list.slice(2)];
    expect(proposePartyAddresses(partial, noCsf, false, false,'Monica Prueba')).toEqual(expect.arrayContaining([expect.objectContaining({ campo:'dom_fiscal_calle', valor:'Agua', fuente:expect.stringContaining('ausencia de CSF') })]));
    expect(proposePartyAddresses(partial, noCsf, false, false,'Persona Distinta').find(field => field.campo === 'dom_particular_calle')?.valor).toBe('Declarada');
    expect(proposePartyAddresses(partial, sources, false).some(field => field.campo.startsWith('dom_fiscal'))).toBe(false);
    expect(proposePartyAddresses(partial, noCsf, false, true).some(field => field.campo.startsWith('dom_fiscal'))).toBe(false);
  });
  it('toma una INE completa antes de CSF y advierte si Generales contradice el domicilio elegido', () => {
    const inputs = [
      { documento_id:'ine', fuente:'qa', tipo_sugerido:'PARTICULAR', calle:'Hidalgo', numero_exterior:'12', colonia:'Centro', codigo_postal:'63000', municipio:'Tepic', estado:'Nayarit' },
      { documento_id:'csf', fuente:'qa', tipo_sugerido:'FISCAL', calle:'Reforma', numero_exterior:'31' },
      { documento_id:'general', fuente:'qa', tipo_sugerido:'PARTICULAR', calle:'Allende', numero_exterior:'88' },
    ];
    const result = resolvePartyAddresses(inputs, sources, false);
    expect(result.fields.find(field => field.campo === 'dom_particular_calle')).toMatchObject({ documento_id:'ine', valor:'Hidalgo' });
    expect(result.observations).toEqual([expect.stringMatching(/Identificación INE\.jpg.*Hidalgo.*Anexo 3\.docx.*Allende/)]);
    expect(resolvePartyAddresses([inputs[0], { ...inputs[2], calle:'C. Hidalgo', numero_exterior:'12' }], sources, false).observations).toEqual([]);
  });
  it('PF-05: una segunda lectura de la INE sin localidad no anula la primera; dos números distintos sí requieren cotejo', () => {
    const ine = { documento_id:'ine', fuente:'qa', tipo_sugerido:'IDENTIFICACION', calle:'Hidalgo', numero_exterior:'12', colonia:'Centro', codigo_postal:'63000', municipio:'Tepic', estado:'Nayarit' };
    for (const pair of [[ine, { ...ine, ciudad:'Centro' }], [{ ...ine, ciudad:'Centro' }, ine]]) {
      const result = resolvePartyAddresses(pair, sources, false);
      expect(result.fields.find(field => field.campo === 'dom_particular_localidad')).toMatchObject({ documento_id:'ine', valor:'Centro' });
    }
    const conflict = resolvePartyAddresses([ine, { ...ine, numero_exterior:'13' }], sources, false);
    expect(conflict.fields).toEqual([]);
    expect(conflict.observations).toEqual([expect.stringContaining('no coinciden')]);
  });
  it('conserva componentes complementarios de la misma CSF sólo cuando el domicilio base coincide', () => {
    const core = { documento_id:'csf', tipo_sugerido:'FISCAL', fuente:'Prueba', calle:'Héroes', numero_exterior:'12', codigo_postal:'63000' };
    const local = { ...core, numero_interior:'3', fragmento:'Int 3', confianza:'LECTURA_DUDOSA' as const };
    const visual = { ...core, calle:'Heroes', pais:'México', fragmento:'País México', confianza:'LECTURA_CLARA' as const };
    const readings = proposePartyAddresses([local, visual], sources, false);
    expect(readings).toEqual(expect.arrayContaining([
      expect.objectContaining({ campo:'dom_fiscal_interior', valor:'3', fragmento:'Int 3', confianza:'LECTURA_DUDOSA' }),
      expect.objectContaining({ campo:'dom_fiscal_pais', valor:'México', fragmento:'País México', confianza:'LECTURA_CLARA' }),
    ]));
    expect(proposePartyAddresses([local, { ...visual, numero_interior:'8' }], sources, false)).toEqual([]);
    expect(proposePartyAddresses([local, { ...visual, numero_exterior:undefined }], sources, false)).toEqual([]);
  });
});

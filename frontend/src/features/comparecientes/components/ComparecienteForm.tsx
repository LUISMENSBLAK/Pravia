import { Building2, Contact, FileBadge, FileText, Home, Landmark, UserRound } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { useEffect, useState } from 'react';
import { apiRequest } from '../../../services/api/client';
import { CatalogCombobox } from '../../prospects/components/CatalogCombobox';
import type { NewComparecienteDraft, PersonType } from '../comparecientes.types';
import styles from '../Comparecientes.module.css';

export type FieldEvidence = {
  estado?: string; fuente?: string; pagina?: number; fragmento?: string; confianza?: string;
  documento_id?: string; valor?: string; categoria?: string; preview?: { documentId: string; name: string; page?: number };
};
type Props = {
  draft: NewComparecienteDraft;
  readOnly: boolean;
  lockType?: boolean;
  sources?: Record<string, FieldEvidence>;
  ineIdentifiers?: { cic?: string; ocr?: string };
  onChange(name: string, value: string): void;
  onOpenSource?(reference: NonNullable<FieldEvidence['preview']>): void;
};

function FieldSource({ source, label, onOpenSource }: { source?: FieldEvidence; label: string; onOpenSource?: Props['onOpenSource'] }) {
  if (!source || source.estado === 'CONSERVAR_ACTUAL') return null;
  if (source.estado === 'EN_CONFLICTO') return <small className={styles.sourceConflict}>Conflicto entre documentos · revisa el valor</small>;
  const convention = source.fragmento?.match(/Convención PRAVIA: (.+)$/)?.[1];
  const issuerRule = source.fragmento?.startsWith('Regla PRAVIA de autoridad:');
  const literal = source.valor?.trim().toLocaleUpperCase('es-MX');
  const fiscalSuggestion = source.fuente === 'CSF (domicilio fiscal)';
  const origin = source.estado === 'CONFIRMADO' ? (fiscalSuggestion ? 'Validado · origen sugerido' : 'Validado')
    : fiscalSuggestion ? 'Sugerido'
    : !convention && !issuerRule && source.confianza === 'LECTURA_CLARA' && literal && source.fragmento?.toLocaleUpperCase('es-MX').includes(literal)
      ? 'Extraído' : 'Sugerido';
  const preview = source.preview;
  return <div className={styles.fieldEvidence}>
    <small className={styles.sourceHint}>Fuente: {source.fuente || 'Documento cargado'}{source.categoria ? ` · ${source.categoria}` : ''}{source.pagina ? ` · p. ${source.pagina}` : ''} · {origin}{convention ? ` · Fecha estimada por convención: ${convention}` : ''}{issuerRule ? ' · Autoridad sugerida por tipo y país emisor' : ''}{source.estado !== 'CONFIRMADO' && source.confianza === 'LECTURA_DUDOSA' ? ' · Verifica este dato antes de guardar' : ''}</small>
    {preview && onOpenSource && <button type="button" className={styles.openEvidence} aria-haspopup="dialog" aria-label={`Abrir fuente de ${label}: ${preview.name}${preview.page ? `, página ${preview.page}` : ''}`} onClick={() => onOpenSource(preview)}><FileText size={14} aria-hidden="true" />Abrir fuente</button>}
  </div>;
}

function Field({ draft, name, label, readOnly, onChange, onOpenSource, type = 'text', required, source, placeholder }: Pick<Props, 'draft' | 'readOnly' | 'onChange' | 'onOpenSource'> & {
  name: string; label: string; type?: string; required?: boolean; source?: FieldEvidence; placeholder?: string;
}) {
  const id = `compareciente-${name}`;
  return <div className={styles.workspaceField}><label htmlFor={id}>{label}{required ? ' *' : ''}</label><input id={id} name={name} type={type} value={draft[name] || ''} readOnly={readOnly} required={required} placeholder={placeholder} onChange={(event) => onChange(name, event.target.value)} /><FieldSource source={source} label={label} onOpenSource={onOpenSource} /></div>;
}

function SelectField({ draft, name, label, readOnly, onChange, onOpenSource, options, source }: Pick<Props, 'draft' | 'readOnly' | 'onChange' | 'onOpenSource'> & { name: string; label: string; options: Array<[string,string]>; source?: FieldEvidence }) {
  const id = `compareciente-${name}`;
  const literal = draft[name] || '';
  const needsReview = Boolean(literal && !options.some(([value]) => value === literal));
  return <div className={styles.workspaceField}><label htmlFor={id}>{label}</label><select id={id} name={name} value={literal} aria-invalid={needsReview || undefined} aria-describedby={needsReview ? `${id}-review` : undefined} disabled={readOnly} onChange={(event) => onChange(name,event.target.value)}>{needsReview && <option value={literal}>{literal} · por revisar</option>}{options.map(([value,label])=><option key={value} value={value}>{label}</option>)}</select>{needsReview && <small id={`${id}-review`} className={styles.sourceConflict}>Lectura literal sin equivalencia confirmada. Revisa y selecciona el valor correcto.</small>}<FieldSource source={source} label={label} onOpenSource={onOpenSource} /></div>;
}

function Section({ icon: Icon, title, children }: { icon: LucideIcon; title: string; children: React.ReactNode }) {
  return <section className={styles.formSection}><header><span><Icon size={17} /></span><h2>{title}</h2></header><div className={styles.workspaceFormGrid}>{children}</div></section>;
}

type EconomicKey = 'actividad_economica' | 'giro';
type EconomicOptions = Record<EconomicKey,{code:string;label:string}[]>;
function EconomicFields(props:Props) {
  const [catalog,setCatalog] = useState<EconomicOptions>();
  const [failed,setFailed] = useState(false);
  const [attempt,retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setFailed(false);
    apiRequest<{data:EconomicOptions}>('/comparecientes/catalogos/economicos',{signal:controller.signal})
      .then(({data}) => { if (!Array.isArray(data?.giro) || !Array.isArray(data?.actividad_economica)) throw Error(); if (!controller.signal.aborted) setCatalog(data); })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => controller.abort();
  },[attempt]);
  return <>{(['actividad_economica','giro'] as const).map(field => {
    const label = field === 'giro' ? 'Giro' : 'Actividad económica';
    const options = (catalog?.[field] || []).map(o => ({code:o.code+' — '+o.label,label:o.code+' — '+o.label}));
    return <div key={field}><CatalogCombobox label={label} options={options} preserveWhileSearching maxResults={50}
      value={props.draft[field] || ''} legacyValue={props.draft[field]} disabled={props.readOnly || !catalog}
      placeholder="Buscar por clave o descripción" emptyLabel="Dejar pendiente"
      onChange={value => props.onChange(field,value)} />
      <FieldSource source={props.sources?.[field]} label={label} onOpenSource={props.onOpenSource}/></div>;
  })}{failed && <div role="status">No se cargaron los catálogos. <button type="button" onClick={()=>retry(n=>n+1)}>Reintentar</button></div>}</>;
}

const addressFields = (prefix: string, title: string, props: Props) => <Section icon={Home} title={title}>
  <Field {...props} name={`${prefix}_calle`} label="Calle" source={props.sources?.[`${prefix}_calle`]} />
  <Field {...props} name={`${prefix}_exterior`} label="Número exterior" source={props.sources?.[`${prefix}_exterior`]} />
  <Field {...props} name={`${prefix}_interior`} label="Número interior" source={props.sources?.[`${prefix}_interior`]} />
  <Field {...props} name={`${prefix}_colonia`} label="Colonia" source={props.sources?.[`${prefix}_colonia`]} />
  <Field {...props} name={`${prefix}_codigo_postal`} label="Código postal" source={props.sources?.[`${prefix}_codigo_postal`]} />
  <Field {...props} name={`${prefix}_municipio`} label="Municipio / Alcaldía" source={props.sources?.[`${prefix}_municipio`]} />
  <Field {...props} name={`${prefix}_localidad`} label="Ciudad / Localidad" source={props.sources?.[`${prefix}_localidad`]} />
  <Field {...props} name={`${prefix}_estado`} label="Estado" source={props.sources?.[`${prefix}_estado`]} />
  <Field {...props} name={`${prefix}_pais`} label="País" source={props.sources?.[`${prefix}_pais`]} />
</Section>;

export const historicalCompanyFields = [
  ['nombre_comercial', 'Nombre comercial'],
  ['duracion', 'Duración'],
  ['folio_mercantil', 'Folio mercantil'],
  ['fecha_inscripcion_mercantil', 'Fecha de inscripción mercantil'],
  ['estatus_societario', 'Estatus societario'],
  ['objeto_social_resumido', 'Objeto social resumido'],
] as const;

function HistoricalCompanyInformation({ draft, sources, onOpenSource }: Pick<Props, 'draft' | 'sources' | 'onOpenSource'>) {
  const entries = historicalCompanyFields.filter(([name]) => draft[name]?.trim());
  if (!entries.length) return null;
  return <details className={`${styles.formSection} ${styles.historicalCompany}`}>
    <summary>Datos societarios históricos</summary>
    <dl className={styles.workspaceFormGrid}>
      {entries.map(([name, label]) => <div key={name} className={name === 'objeto_social_resumido' ? styles.fullWidth : undefined}>
        <dt>{label}</dt><dd>{draft[name]}<FieldSource source={sources?.[name]} label={label} onOpenSource={onOpenSource} /></dd>
      </div>)}
    </dl>
  </details>;
}

export function ComparecienteForm(props: Props) {
  const { draft, readOnly, onChange, sources = {} } = props;
  const setType = (type: PersonType) => onChange('tipo_persona', type);
  const fullName = [draft.nombre,draft.apellido_paterno,draft.apellido_materno].filter(Boolean).join(' ').toLocaleUpperCase('es-MX');
  return <div className={styles.workspaceForm}>
    <fieldset className={styles.personTypeSelector} disabled={readOnly || props.lockType}><legend>Tipo de persona</legend><button type="button" aria-pressed={draft.tipo_persona === 'FISICA'} onClick={() => setType('FISICA')}><UserRound />Persona física</button><button type="button" aria-pressed={draft.tipo_persona === 'MORAL'} onClick={() => setType('MORAL')}><Building2 />Persona moral</button></fieldset>
    {draft.tipo_persona === 'FISICA' ? <>
      <Section icon={UserRound} title="Información general">
        <Field {...props} name="nombre" label="Nombre(s)" required source={sources.nombre} />
        <Field {...props} name="apellido_paterno" label="Primer apellido" source={sources.apellido_paterno} />
        <Field {...props} name="apellido_materno" label="Segundo apellido" source={sources.apellido_materno} />
        <label className={`${styles.workspaceField} ${styles.fullWidth}`}><span>Nombre completo calculado</span><input value={fullName} readOnly aria-readonly="true" /></label>
        <Field {...props} name="aliases" label="Alias o nombres conocidos" placeholder="Separados por coma" source={sources.aliases} />
        <SelectField {...props} name="pep_estado" label="Persona políticamente expuesta (PEP)" options={[["PENDIENTE","Pendiente / desconocido"],["NO","No"],["SI","Sí"]]} source={sources.pep_estado} />
        {draft.pep_estado === 'SI' && <Field {...props} name="relacion_pep" label="Relación o cargo PEP" />}
      </Section>
      <Section icon={Landmark} title="Identificadores y actividad">
        <Field {...props} name="rfc" label="RFC" source={sources.rfc} />
        <Field {...props} name="curp" label="CURP" source={sources.curp} />
        <Field {...props} name="fecha_nacimiento" label="Fecha de nacimiento" type="date" source={sources.fecha_nacimiento} />
        <Field {...props} name="lugar_nacimiento" label="Lugar de nacimiento" source={sources.lugar_nacimiento} />
        <Field {...props} name="pais_nacimiento" label="País de nacimiento" source={sources.pais_nacimiento} />
        <Field {...props} name="nacionalidad" label="Nacionalidad" source={sources.nacionalidad} />
        <SelectField {...props} name="sexo" label="Sexo" options={[["","Sin especificar"],["MASCULINO","Masculino"],["FEMENINO","Femenino"],["OTRO","Otro"]]} source={sources.sexo} />
        <SelectField {...props} name="estado_civil" label="Estado civil" options={[["","Sin especificar"],["SOLTERO","Soltero(a)"],["CASADO","Casado(a)"],["DIVORCIADO","Divorciado(a)"],["VIUDO","Viudo(a)"],["UNION_LIBRE","Unión libre"]]} source={sources.estado_civil} />
        <SelectField {...props} name="regimen_matrimonial" label="Régimen matrimonial" options={[["","Sin especificar"],["SOCIEDAD_CONYUGAL","Sociedad conyugal"],["SEPARACION_DE_BIENES","Separación de bienes"],["SOCIEDAD_LEGAL","Sociedad legal"],["OTRO","Otro"]]} source={sources.regimen_matrimonial} />
        <Field {...props} name="escolaridad" label="Escolaridad" source={sources.escolaridad} />
        <Field {...props} name="ocupacion" label="Ocupación o profesión" source={sources.ocupacion} />
        <EconomicFields {...props} />
      </Section>
    </> : <Section icon={Building2} title="Información de la persona moral">
      <Field {...props} name="razon_social" label="Razón social" required source={sources.razon_social} />
      <Field {...props} name="tipo_societario" label="Tipo societario" source={sources.tipo_societario} />
      <Field {...props} name="rfc" label="RFC" source={sources.rfc} />
      <Field {...props} name="nacionalidad" label="Nacionalidad" source={sources.nacionalidad} />
      <Field {...props} name="fecha_constitucion" label="Fecha de constitución" type="date" source={sources.fecha_constitucion} />
      <SelectField {...props} name="admision_extranjeros" label="Admisión de extranjeros" options={[['','Pendiente'],['CON_ADMISION','Con admisión de extranjeros'],['SIN_ADMISION','Sin admisión de extranjeros']]} source={sources.admision_extranjeros}/>
      <EconomicFields {...props}/>
    </Section>}
    <Section icon={Contact} title="Contacto"><Field {...props} name="telefono" label="Teléfono" type="tel" source={sources.telefono} /><Field {...props} name="correo" label="Correo electrónico" type="email" source={sources.correo} /></Section>
    {draft.tipo_persona === 'FISICA' ? addressFields('dom_particular','Domicilio particular',props) : addressFields('dom_social','Domicilio social',props)}
    {addressFields('dom_fiscal','Domicilio fiscal',props)}
    {draft.tipo_persona === 'MORAL' && <HistoricalCompanyInformation draft={draft} sources={sources} onOpenSource={props.onOpenSource} />}
    {draft.tipo_persona === 'FISICA' && <Section icon={FileBadge} title="Identificación oficial">
      <SelectField {...props} name="tipo_identificacion" label="Tipo de identificación" options={[["INE","INE"],["PASAPORTE","Pasaporte"],["CEDULA_PROFESIONAL","Cédula profesional"],["DOCUMENTO_MIGRATORIO","Documento migratorio"],["OTRA","Otra"]]} source={sources.tipo_identificacion} />
      <Field {...props} name="folio_identificacion" label="Folio" source={sources.folio_identificacion} />
      {(props.ineIdentifiers?.cic||props.ineIdentifiers?.ocr)&&<fieldset className={styles.ineIdentifierSelector}><legend>Identificadores detectados en INE</legend>{props.ineIdentifiers.cic&&<label><input type="radio" name="ine-identifier" checked={draft.folio_identificacion===props.ineIdentifiers.cic} disabled={readOnly} onChange={()=>onChange('folio_identificacion',props.ineIdentifiers!.cic!)}/><span>CIC: <strong>{props.ineIdentifiers.cic}</strong></span></label>}{props.ineIdentifiers.ocr&&<label><input type="radio" name="ine-identifier" checked={draft.folio_identificacion===props.ineIdentifiers.ocr} disabled={readOnly} onChange={()=>onChange('folio_identificacion',props.ineIdentifiers!.ocr!)}/><span>OCR: <strong>{props.ineIdentifiers.ocr}</strong></span></label>}<small>Elige uno. Si ambos fueron detectados, PRAVIA no selecciona automáticamente.</small></fieldset>}
      <Field {...props} name="autoridad_emisora" label="Autoridad emisora" source={sources.autoridad_emisora} />
      <Field {...props} name="pais_emisor" label="País emisor" source={sources.pais_emisor} />
      <Field {...props} name="fecha_expedicion_identificacion" label="Fecha de expedición" type="date" source={sources.fecha_expedicion_identificacion} />
      <Field {...props} name="fecha_vencimiento_identificacion" label="Fecha de vencimiento" type="date" source={sources.fecha_vencimiento_identificacion} />
    </Section>}
    <section className={styles.formSection}><header><span><FileBadge size={17}/></span><h2>Observaciones notariales</h2></header><label className={styles.notarialNotes}><span className={styles.srOnly}>Observaciones notariales</span><textarea value={draft.observaciones || ''} readOnly={readOnly} onChange={(event)=>onChange('observaciones',event.target.value)} rows={5} placeholder="Notas humanas relevantes para la operación notarial" /></label></section>
  </div>;
}

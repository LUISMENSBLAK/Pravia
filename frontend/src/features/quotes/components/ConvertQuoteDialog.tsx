import { useEffect, useState } from 'react';
import { LoaderCircle } from 'lucide-react';
import { Link } from 'react-router-dom';
import { quotesService } from '../quotes.service';
import type { Quote, QuoteActTypeOption } from '../quotes.types';
import { QuoteActionDialog } from './QuoteActionDialog';
import { useAuth } from '../../auth/AuthProvider';
import { ComparecientePicker } from '../../comparecientes/components/ComparecientePicker';
import type { ComparecienteListItem } from '../../comparecientes/comparecientes.types';
import { quoteClientName } from '../quoteFormatters';
import styles from '../Quotes.module.css';

type Result = { id: string; numero_pravia?: string; idempotent?: boolean };

export function ConvertQuoteDialog({ quote, onClose, onDone }: { quote: Quote; onClose: () => void; onDone: (result: Result) => void }) {
  const { user } = useAuth();
  const localNow = () => new Date(Date.now() - new Date().getTimezoneOffset() * 60_000).toISOString().slice(0, 23);
  const canonical = Boolean(quote.workflow?.stage);
  const existingApplicant = quote.solicitante_formal;
  const needsApplicant = canonical && (!existingApplicant || Boolean(existingApplicant.archived_at) || (Boolean(existingApplicant.estatus) && existingApplicant.estatus !== 'ACTIVO'));
  const [newApplicant, setNewApplicant] = useState<ComparecienteListItem | null>(null);
  const [effectiveAt, setEffectiveAt] = useState(localNow);
  const [key] = useState(() => crypto.randomUUID());
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [actTypes, setActTypes] = useState<QuoteActTypeOption[]>([]);
  const [selectedActId, setSelectedActId] = useState('');
  const [applicantRoles, setApplicantRoles] = useState<Record<string, string>>({});
  const [actsStatus, setActsStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [unavailableActNames, setUnavailableActNames] = useState<string[]>([]);
  const [series, setSeries] = useState<Array<{ code: string; label: string }>>([{ code: '', label: 'Ordinaria' }]);
  const [selectedSeries, setSelectedSeries] = useState('');
  const [newSeries, setNewSeries] = useState('');
  const [seriesError, setSeriesError] = useState('');
  const [responsibles, setResponsibles] = useState<Array<{ id: string; nombre: string; apellido?: string | null }>>([]);
  const [responsibleId, setResponsibleId] = useState('');
  const [responsibleStatus, setResponsibleStatus] = useState<'loading' | 'ready' | 'error'>('loading');

  useEffect(() => {
    let active = true;
    void quotesService.expedienteResponsibles(quote.id).then((rows) => {
      if (!active) return;
      setResponsibles(rows);
      setResponsibleId(rows.some((row) => row.id === quote.user_id) ? quote.user_id : '');
      setResponsibleStatus('ready');
    }).catch(() => { if (active) setResponsibleStatus('error'); });
    return () => { active = false; };
  }, [quote.id, quote.user_id]);

  useEffect(() => {
    void quotesService.expedienteSeries().then(setSeries).catch(() => setSeriesError('No pudimos cargar las series configuradas. Sólo está disponible la ordinaria.'));
  }, []);

  const addSeries = async () => {
    const code = newSeries.trim().toUpperCase();
    if (!/^[A-Z][A-Z0-9]{1,15}$/.test(code) || code === 'EXP') return setSeriesError('Usa un código de 2 a 16 letras o números, iniciado por letra.');
    setSeriesError('');
    try {
      await quotesService.createExpedienteSeries(code);
      setSeries(await quotesService.expedienteSeries());
      setSelectedSeries(code);
      setNewSeries('');
    } catch (cause) { setSeriesError(cause instanceof Error ? cause.message : 'No pudimos configurar la serie.'); }
  };

  useEffect(() => {
    const controller = new AbortController();
    void quotesService.actTypes(controller.signal).then((types) => {
      if (canonical) {
        const accepted = quote.actos ?? [];
        const configured = accepted.map((item) => types.find((type) => type.id === item.tipo_acto_id));
        if (!accepted.length || configured.some((item) => !item)) {
          setUnavailableActNames(accepted.filter((_, index) => !configured[index]).map((item) => item.tipo_acto.nombre));
          setActsStatus('error');
          return;
        }
        setUnavailableActNames([]);
        setActTypes(configured as QuoteActTypeOption[]);
        setSelectedActId(accepted[0].tipo_acto_id);
      } else {
        const normalized = (value: string) => value.normalize('NFD').replace(/[\u0300-\u036f]/g, '').trim().toLocaleLowerCase('es-MX');
        const prospectAct = normalized(quote.prospecto?.tipo_acto || '');
        setActTypes(types);
        setSelectedActId(types.find((type) => normalized(type.nombre) === prospectAct)?.id || '');
      }
      setActsStatus('ready');
    }).catch((cause) => {
      if (!(cause instanceof DOMException && cause.name === 'AbortError')) setActsStatus('error');
    });
    return () => controller.abort();
  }, [canonical, quote.actos, quote.prospecto?.tipo_acto]);

  const rolesConfirmed = !canonical || Boolean(quote.actos?.every((item) => applicantRoles[item.id]));
  const convert = async () => {
    if (!selectedActId) { setError('Selecciona el tipo de acto que tendrá el expediente.'); return; }
    if (!responsibles.some((row) => row.id === responsibleId)) { setError('Selecciona un responsable activo de esta Notaría.'); return; }
    if (!rolesConfirmed) { setError('Confirma la participación del solicitante formal en cada acto.'); return; }
    if (needsApplicant && !newApplicant) { setError('Vincula un compareciente activo como cliente.'); return; }
    setSaving(true);
    setError('');
    try {
      const solicitanteCaracterPorActo = Object.fromEntries((quote.actos ?? []).map((item) => [
        item.id, applicantRoles[item.id] === 'NO_PARTICIPA' ? null : applicantRoles[item.id],
      ]));
      onDone(await quotesService.convert(quote.id, canonical
        ? { expectedVersion: quote.workflow!.version, idempotencyKey: key, confirm: true,
          effectiveAt: new Date(effectiveAt).toISOString(), tipoActoId: selectedActId, abogadoId: responsibleId,
          folioSeries: selectedSeries || undefined, formalApplicantId: newApplicant?.id, solicitanteCaracterPorActo }
        : { tipoActoId: selectedActId, abogadoId: responsibleId, folioSeries: selectedSeries || undefined }));
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : 'No se pudo crear el expediente.');
      setSaving(false);
    }
  };
  const missingCharacters = quote.conversion?.failures.some((failure) => failure.includes('caracteres de comparecientes'));
  const missingCharacterActId = quote.actos?.find((act) => !actTypes.find((type) => type.id === act.tipo_acto_id)?.tipoActoCaracteresCompareciente?.length)?.tipo_acto_id;

  return <QuoteActionDialog title="Convertir a expediente" description="Se creará un expediente con todos los actos aceptados, sin aplicar movimientos financieros." onClose={onClose} footer={<>
    <button type="button" className={styles.secondaryButton} onClick={onClose}>Cancelar</button>
    <button type="button" className={styles.primaryButton} disabled={saving || actsStatus !== 'ready' || responsibleStatus !== 'ready' || !responsibleId || !selectedActId || !rolesConfirmed || !quote.conversion?.eligible || (canonical && !effectiveAt) || (needsApplicant && !newApplicant)} onClick={convert}>
      {saving && <LoaderCircle className={styles.spin} size={17} />}Convertir en expediente
    </button>
  </>}>
    <dl className={styles.confirmationList}>
      <div><dt>Cliente</dt><dd>{quoteClientName(quote)}</dd></div>
      <div><dt>Actos</dt><dd>{actTypes.length ? actTypes.map((item) => item.nombre).join(' · ') : quote.prospecto?.tipo_acto || 'Sin especificar'}</dd></div>
      <div><dt>Solicitante formal</dt><dd>{quote.solicitante_formal?.nombre_busqueda || 'Sin confirmar'}</dd></div>
      <div><dt>Cotización</dt><dd>{quote.numero_cotizacion || quote.numero_solicitud}</dd></div>
      <div><dt>Responsable de cotización</dt><dd>{quote.creada_por?.nombre || 'Sin responsable visible'}</dd></div>
    </dl>
    {needsApplicant && (user?.permissions?.includes('comparecientes.read')
      ? <ComparecientePicker label="Vincular cliente con un compareciente" value={newApplicant} onChange={(next) => { setNewApplicant(next); setApplicantRoles({}); }} disabled={saving} />
      : <p role="note">Se necesita permiso de lectura de Comparecientes para vincular al cliente.</p>)}
    <label className={styles.confirmDate}><span>Responsable del expediente</span><select aria-label="Responsable del expediente" value={responsibleId} onChange={(event) => setResponsibleId(event.target.value)} disabled={responsibleStatus !== 'ready'}>
      <option value="">{responsibleStatus === 'loading' ? 'Cargando responsables…' : 'Seleccionar responsable autorizado'}</option>
      {responsibles.map((row) => <option key={row.id} value={row.id}>{[row.nombre, row.apellido].filter(Boolean).join(' ')}</option>)}
    </select><small>Se conserva el responsable actual cuando está activo; puedes elegir otro de esta Notaría antes de confirmar.</small></label>
    {responsibleStatus === 'error' && <p className={styles.formError} role="alert">No pudimos cargar responsables autorizados. Cierra y vuelve a intentar.</p>}
    <label className={styles.confirmDate}><span>Serie del expediente</span><select value={selectedSeries} onChange={(event) => setSelectedSeries(event.target.value)}>{series.map((item) => <option key={item.code || 'ordinary'} value={item.code}>{item.label}</option>)}</select><small>La serie ordinaria conserva el formato EXP-####-AAAA.</small></label>
    {['DIRECCION', 'ADMINISTRACION'].includes(user?.role ?? '') && <div className={styles.confirmDate}><label htmlFor="exp-new-series">Configurar nueva serie de expedientes</label><input id="exp-new-series" value={newSeries} maxLength={16} placeholder="ESP" onChange={(event) => setNewSeries(event.target.value.toUpperCase())} /><button type="button" className={styles.secondaryButton} onClick={() => void addSeries()}>Agregar serie</button></div>}
    {seriesError && <p className={styles.formError} role="alert">{seriesError}</p>}
    <label className={styles.confirmDate}>
      <span>{canonical ? 'Acto principal del expediente' : 'Tipo de acto del expediente'}</span>
      <select aria-label="Tipo de acto del expediente" value={selectedActId} onChange={(event) => { setSelectedActId(event.target.value); setError(''); }} disabled={actsStatus !== 'ready'}>
        <option value="">{actsStatus === 'loading' ? 'Cargando catálogo…' : 'Selecciona un tipo de acto'}</option>
        {actTypes.map((type) => <option key={type.id} value={type.id}>{type.nombre}</option>)}
      </select>
      {canonical && <small>Los demás actos aceptados también se incorporarán al expediente.</small>}
    </label>
    {canonical && quote.actos?.map((act) => {
      const type = actTypes.find((item) => item.id === act.tipo_acto_id);
      return <label className={styles.confirmDate} key={act.id}>
        <span>Carácter de {newApplicant?.nombre || (!needsApplicant && existingApplicant?.nombre_busqueda) || 'solicitante formal'} en {act.tipo_acto.nombre}</span>
        <select aria-label={`Carácter del solicitante en ${act.tipo_acto.nombre}`} value={applicantRoles[act.id] || ''} onChange={(event) => setApplicantRoles((current) => ({ ...current, [act.id]: event.target.value }))} disabled={actsStatus !== 'ready'}>
          <option value="">Selecciona su participación</option>
          <option value="NO_PARTICIPA">No participa como compareciente en este acto</option>
          {type?.tipoActoCaracteresCompareciente?.map((role) => <option key={role.caracter_id} value={role.caracter_id}>{role.caracter.nombre}</option>)}
        </select>
      </label>;
    })}
    {actsStatus === 'error' && <div className={styles.formError} role="alert">{canonical
      ? unavailableActNames.length
        ? `No se puede convertir: ${unavailableActNames.join(', ')} ${unavailableActNames.length === 1 ? 'no está disponible' : 'no están disponibles'} en el catálogo activo. Revisa estos actos antes de continuar.`
        : 'La cotización no tiene actos estructurados aceptados o disponibles. Corrige la cotización antes de convertir.'
      : 'No pudimos cargar el catálogo de actos. Cierra el diálogo e inténtalo nuevamente.'}</div>}
    {canonical && <label className={styles.confirmDate}><span>Fecha y hora efectiva</span><input type="datetime-local" step="0.001" max={localNow()} value={effectiveAt} onChange={(event) => setEffectiveAt(event.target.value)} required /></label>}
    {quote.conversion && !quote.conversion.eligible && <div className={styles.requirements}><strong>Requisitos pendientes</strong><ul>{quote.conversion.failures.map((failure) => <li key={failure}>{failure}</li>)}</ul>{missingCharacters && missingCharacterActId && <Link className={styles.secondaryButton} to={`/configuracion/actos-tiempos?focusAct=${encodeURIComponent(missingCharacterActId)}&returnTo=${encodeURIComponent(`/cotizaciones/${quote.id}`)}`}>Revisar caracteres del acto</Link>}</div>}
    {error && <div className={styles.formError} role="alert">{error}</div>}
  </QuoteActionDialog>;
}

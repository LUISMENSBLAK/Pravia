import type { ISRDocumentLink, ISRV3Party } from './isr.types';
import styles from './ISRCalculationModePicker.module.css';

type Review = NonNullable<ISRV3Party['agrarianExemption']>;
const initial: Review = { status: 'POR_REVISAR', category: '', titleDocumentId: '', transferDocumentId: '', titleAndStatusVerified: false,
  firstTransferVerified: false, beforeNotaryVerified: false, agrarianRequirementsVerified: false };

export function ISRAgrarianExemption({ party, operationDate, documents, disabled, onChange }: {
  party: ISRV3Party; operationDate: string; documents: ISRDocumentLink[]; disabled: boolean; onChange(value: Review | undefined): void;
}) {
  const review = party.agrarianExemption;
  const partyName = party.name || 'enajenante';
  const partyKey = JSON.stringify([party.id, party.sourceComparecienteId || '', party.name, party.rfc || '', party.percentage]);
  const activeDocs = documents.filter(item => item.estatus === 'ACTIVO');
  const has = (id: string) => activeDocs.some(item => item.documento_id === id);
  const checks = [
    ['titleAndStatusVerified', 'El título acredita la titularidad y la calidad de ejidatario o comunero'],
    ['firstTransferVerified', 'Es la primera transmisión por ese titular'],
    ['beforeNotaryVerified', 'La transmisión está formalizada ante fedatario público'],
    ['agrarianRequirementsVerified', 'Cumple la legislación agraria aplicable'],
  ] as const;
  const ready = Boolean(party.subjectType === 'PF' && party.fiscalResidence === 'MEXICO' && review?.category && has(review.titleDocumentId)
    && has(review.transferDocumentId) && checks.every(([key]) => review[key]) && !party.homeExemption?.requested);
  const stale = review?.status === 'ACREDITADA' && (!ready || review.reviewedOperationDate !== operationDate || review.reviewedPartyKey !== partyKey);
  const patch = (change: Partial<Review>) => onChange({ ...initial, ...review, status: 'POR_REVISAR', reviewedOperationDate: undefined, reviewedPartyKey: undefined, ...change });
  const options = (selected: string) => <>
    <option value="">Selecciona un documento activo</option>
    {selected && !has(selected) && <option value={selected} disabled>Documento ya no disponible</option>}
    {activeDocs.map(item => <option value={item.documento_id} key={item.id}>{item.documento.nombre_original}</option>)}
  </>;
  return <fieldset className={styles.conditional} disabled={disabled}>
    <legend>Primera transmisión agraria · {partyName}</legend>
    <label className={styles.confirm}><input type="checkbox" checked={Boolean(review)} onChange={event => onChange(event.target.checked ? { ...initial } : undefined)} /> Revisar exención agraria</label>
    {review && <>
      <div className={styles.fields}>
        <label>Tipo de derecho que se transmite<select value={review.category} onChange={event => patch({ category: event.target.value as Review['category'], titleAndStatusVerified: false, firstTransferVerified: false, agrarianRequirementsVerified: false })}>
          <option value="">Selecciona el supuesto</option><option value="DERECHOS_PARCELARIOS">Derechos parcelarios</option><option value="PARCELA_DOMINIO_PLENO">Parcela con dominio pleno</option><option value="DERECHOS_COMUNEROS">Derechos comuneros</option>
        </select></label>
        <label>Certificado o título agrario<select value={review.titleDocumentId} onChange={event => patch({ titleDocumentId: event.target.value, titleAndStatusVerified: false, firstTransferVerified: false, agrarianRequirementsVerified: false })}>{options(review.titleDocumentId)}</select></label>
        <label>Instrumento de transmisión<select value={review.transferDocumentId} onChange={event => patch({ transferDocumentId: event.target.value, beforeNotaryVerified: false, firstTransferVerified: false, agrarianRequirementsVerified: false })}>{options(review.transferDocumentId)}</select></label>
      </div>
      {checks.map(([key, label]) => <div key={key}><label className={styles.confirm}><input type="checkbox" checked={review[key]} onChange={event => patch({ [key]: event.target.checked })} /> {label}</label></div>)}
      <div className={styles.fields}><label>Conclusión de la revisión<select value={stale ? 'POR_REVISAR' : review.status} onChange={event => {
        const status = event.target.value as Review['status'];
        if (status === 'ACREDITADA' && !ready) return;
        patch({ status, ...(status === 'ACREDITADA' ? { reviewedOperationDate: operationDate, reviewedPartyKey: partyKey } : {}) });
      }}>
        <option value="POR_REVISAR">Pendiente de revisión</option><option disabled={!ready} value="ACREDITADA">Exención acreditada</option><option value="NO_ACREDITADA">No acreditada: calcular enajenación ordinaria</option>
      </select></label></div>
      <p>{stale ? 'Cambió el enajenante, la fecha, la participación o el soporte. Reconfirma para volver a usar la exención.' : 'Confirma los soportes del artículo 93, fracción XXVIII. La revisión no modifica el ISR por adquisición ni el IVA.'}</p>
    </>}
  </fieldset>;
}

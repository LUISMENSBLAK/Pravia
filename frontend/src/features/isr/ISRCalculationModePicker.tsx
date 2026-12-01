import type { ISRCalculationMode, ISRDocumentLink, ISRV3Input, ISRV3Party } from './isr.types';
import styles from './ISRCalculationModePicker.module.css';

export const calculationModes: ReadonlyArray<{ id: ISRCalculationMode; title: string; description: string }> = [
  { id: 'SOLO_TERRENO', title: 'Sólo terreno', description: 'Enajenación sin construcción.' },
  { id: 'MISMA_FECHA', title: 'Terreno y construcción — misma fecha', description: 'Una fecha común de adquisición.' },
  { id: 'DIFERENTE_FECHA', title: 'Terreno y construcción — diferente fecha', description: 'Separa valores, costos y fechas.' },
  { id: 'EXCEDENTE_TERRENO', title: 'Excedente de terreno', description: 'Revisa la parte fuera de la exención habitacional.' },
  { id: 'SOLO_ADQUISICION', title: 'Sólo adquisición', description: 'Calcula la obligación del adquirente por separado.' },
];

export function selectedCalculationMode(input: ISRV3Input): ISRCalculationMode {
  return input.calculationMode || (input.property.type === 'TERRENO' ? 'SOLO_TERRENO' : input.property.sameAcquisitionDate ? 'MISMA_FECHA' : 'DIFERENTE_FECHA');
}

export function visibleFiscalProperty(input: ISRV3Input): ISRV3Input['property'] {
  const { calculationMode: mode, property } = input;
  if (mode === 'SOLO_TERRENO') return { ...property, type: 'TERRENO', sameAcquisitionDate: true };
  if (mode === 'EXCEDENTE_TERRENO') return { ...property, type: 'CASA_HABITACION' };
  if (mode === 'MISMA_FECHA' || mode === 'DIFERENTE_FECHA') return { ...property, type: property.type === 'TERRENO' ? 'TERRENO_CONSTRUCCION' : property.type, sameAcquisitionDate: mode === 'MISMA_FECHA' };
  return property;
}

export function ISRCalculationModePicker({ value, disabled, onChange }: { value: ISRCalculationMode; disabled: boolean; onChange(mode: ISRCalculationMode): void }) {
  return <fieldset className={styles.modeFieldset} disabled={disabled} aria-describedby="isr-mode-hint">
    <legend>Tipo de cálculo</legend>
    <div className={styles.modeGrid}>{calculationModes.map(mode => <label key={mode.id} data-selected={mode.id === value}>
      <input type="radio" name="isr-calculation-mode" value={mode.id} checked={mode.id === value} onChange={() => onChange(mode.id)} aria-describedby={`mode-${mode.id}-hint`} />
      <span><strong>{mode.title}</strong><small id={`mode-${mode.id}-hint`}>{mode.description}</small></span>
    </label>)}</div>
    <p id="isr-mode-hint">Cambiar de modalidad conserva el borrador y no modifica las versiones anteriores.</p>
  </fieldset>;
}

type Excess = NonNullable<ISRV3Input['landExcess']>;
export function ISRLandExcessFields({ value, documents, disabled, onChange }: { value?: Excess; documents: ISRDocumentLink[]; disabled: boolean; onChange(value: Excess): void }) {
  const current = value || { terrainArea: '', residentialFootprint: '', saleAmount: '', verified: false };
  const patch = (change: Partial<Excess>) => onChange({ ...current, verified: false, ...change });
  return <fieldset className={styles.conditional} disabled={disabled}>
    <legend>Superficies y valoración del excedente</legend>
    <div className={styles.fields}>
      <label>Superficie del terreno (m²)<input inputMode="decimal" value={current.terrainArea} onChange={event => patch({ terrainArea: event.target.value })} /></label>
      <label>Área cubierta habitacional (m²)<input inputMode="decimal" value={current.residentialFootprint} onChange={event => patch({ residentialFootprint: event.target.value })} /></label>
      <label>Precio documentado del excedente<input inputMode="decimal" value={current.saleAmount} onChange={event => patch({ saleAmount: event.target.value })} /></label>
      <label>Documento de soporte del excedente<select value={current.supportDocumentId || ''} onChange={event => patch({ supportDocumentId: event.target.value || undefined })}>
        <option value="">Selecciona un documento activo</option>
        {documents.filter(doc => doc.estatus !== 'INACTIVO').map(doc => <option value={doc.documento_id} key={doc.id}>{doc.documento.nombre_original}</option>)}
      </select></label>
    </div>
    <p>Usa la huella cubierta habitacional, no la suma de las plantas. Si hay excedente, su precio y costos deben estar documentados; el motor no los calcula por metros cuadrados.</p>
    <label className={styles.confirm}><input type="checkbox" checked={current.verified} disabled={!current.supportDocumentId} onChange={event => patch({ verified: event.target.checked })} /> Superficies y valoración verificadas con el soporte</label>
  </fieldset>;
}

type Allocation = NonNullable<ISRV3Party['excessAllocation']>;
export function ISRExcessAllocation({ value, disabled, onChange }: { value?: Allocation; disabled: boolean; onChange(value: Allocation): void }) {
  const current = value || { updatedCost: '', deductions: '', verified: false };
  const patch = (change: Partial<Allocation>) => onChange({ ...current, verified: false, ...change });
  return <fieldset className={styles.conditional} disabled={disabled}>
    <legend>Importes individuales atribuibles al excedente</legend>
    <div className={styles.fields}>
      <label>Costo actualizado del excedente<input inputMode="decimal" value={current.updatedCost} onChange={event => patch({ updatedCost: event.target.value })} /></label>
      <label>Deducciones del excedente<input inputMode="decimal" value={current.deductions} onChange={event => patch({ deductions: event.target.value })} /></label>
    </div>
    <p>Desglosa los totales del enajenante. No añadas estos importes como una segunda deducción. Indica cero expresamente cuando corresponda.</p>
    <label className={styles.confirm}><input type="checkbox" checked={current.verified} onChange={event => patch({ verified: event.target.checked })} /> Distribución individual verificada</label>
  </fieldset>;
}

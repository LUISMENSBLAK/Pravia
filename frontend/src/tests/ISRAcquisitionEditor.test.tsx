import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ISRAcquisitionEditor } from '../features/isr/ISRAcquisitionEditor';
import type { ISRV3Input, ISRV3Party } from '../features/isr/isr.types';

const layer: NonNullable<ISRV3Party['acquisitionLayers']>[number] = { id: 'land', percentage: '100', acquisitionAct: 'ONEROSA', legalDate: '2016-11-11', fiscalDate: '2016-11-11', adjustedLandCost: '612000', adjustedConstructionCost: '0', source: 'Antecedente', verified: true };
const input: ISRV3Input = { schemaVersion: 3, taxYear: 2026, operationDate: '2026-11-11', act: { id: 'act', name: 'Compraventa', fiscalClassification: 'COMPRAVENTA' }, property: { type: 'TERRENO_CONSTRUCCION', sameAcquisitionDate: false }, values: { operation: '2500000', appraisal: '2500000', cadastral: '', landSale: '1000000', constructionSale: '1500000' }, calculateIVA: false, parties: [], deductions: [] };

describe('Captura de adquisiciones por componente', () => {
  it('no reclasifica documentos históricos silenciosamente y exige nueva confirmación al elegir componente', () => {
    const change = vi.fn();
    render(<ISRAcquisitionEditor layer={layer} input={input} disabled={false} onChange={change} />);
    const select = screen.getByRole('combobox', { name: 'Componente de esta adquisición' });
    expect(select).toHaveValue('AMBOS');
    expect(change).not.toHaveBeenCalled();
    fireEvent.change(select, { target: { value: 'TERRENO' } });
    expect(change).toHaveBeenCalledExactlyOnceWith({ component: 'TERRENO', verified: false });
    expect(screen.getByLabelText('Costo terreno')).toHaveValue('612000');
    expect(screen.getByText(/no se suma la participación/)).toBeInTheDocument();
  });
  it('restaura componente y fechas del borrador; deshabilita clasificación cuando no hay permiso', () => {
    const { rerender } = render(<ISRAcquisitionEditor layer={{ ...layer, component: 'CONSTRUCCION', fiscalDate: '2021-11-11' }} input={input} disabled={false} onChange={vi.fn()} />);
    expect(screen.getByRole('combobox', { name: 'Componente de esta adquisición' })).toHaveValue('CONSTRUCCION');
    expect(screen.getByLabelText('Fecha fiscal')).toHaveValue('2021-11-11');
    rerender(<ISRAcquisitionEditor layer={layer} input={input} disabled onChange={vi.fn()} />);
    expect(screen.getByRole('combobox', { name: 'Componente de esta adquisición' })).toBeDisabled();
  });
  it('no presenta un selector innecesario para sólo terreno', () => {
    render(<ISRAcquisitionEditor layer={layer} input={{ ...input, property: { type: 'TERRENO', sameAcquisitionDate: true } }} disabled={false} onChange={vi.fn()} />);
    expect(screen.queryByRole('combobox', { name: 'Componente de esta adquisición' })).not.toBeInTheDocument();
  });
});

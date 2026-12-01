import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { DocumentClassificationDialog } from '../features/comparecientes/components/DocumentClassificationDialog';
import type { WorkspaceDocument } from '../features/comparecientes/components/ComparecienteDocuments';

const target: WorkspaceDocument = { id: 'target', name: 'Pasaporte anterior.pdf', category: 'PASAPORTE', vigencia: 'HISTORICO' };
const prior: WorkspaceDocument = { id: 'prior', name: 'Pasaporte actual.pdf', category: 'PASAPORTE', vigencia: 'VIGENTE' };

describe('Confirmación de clasificación y restauración', () => {
  it('restaurar categoría ocupada requiere confirmación explícita, conservar original e identificar sustituto', async () => {
    const save = vi.fn(async () => {}), close = vi.fn();
    render(<DocumentClassificationDialog document={target} documents={[target, prior]} restore onClose={close} onSave={save} />);
    expect(screen.getByRole('button', { name: 'Guardar clasificación' })).toBeDisabled();
    expect(screen.getByRole('note')).toHaveTextContent('Pasaporte actual.pdf');
    expect(save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('checkbox', { name: /Confirmo sustituirlo/ }));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar clasificación' }));
    await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith('PASAPORTE', 'VIGENTE', 'prior'));
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
  });
  it('INE y pasaporte no se consideran la misma categoría; cancelar no escribe', () => {
    const save = vi.fn(), close = vi.fn();
    render(<DocumentClassificationDialog document={target} documents={[target, { ...prior, category: 'INE' }]} restore onClose={close} onSave={save} />);
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Guardar clasificación' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(close).toHaveBeenCalledOnce(); expect(save).not.toHaveBeenCalled();
  });
  it('un error conserva el diálogo y las decisiones; reintentar no requiere reiniciar', async () => {
    const save = vi.fn().mockRejectedValueOnce(new Error('El documento cambió en otra sesión.')).mockResolvedValueOnce(undefined);
    const close = vi.fn();
    render(<DocumentClassificationDialog document={target} documents={[target, prior]} restore onClose={close} onSave={save} />);
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Guardar clasificación' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('El documento cambió');
    expect(close).not.toHaveBeenCalled(); expect(screen.getByRole('checkbox')).toBeChecked();
    fireEvent.click(screen.getByRole('button', { name: 'Guardar clasificación' }));
    await waitFor(() => expect(close).toHaveBeenCalledOnce());
    expect(save).toHaveBeenCalledTimes(2);
  });
  it('clasifica cada documento temporal después de cargar, sin ofrecer historial ficticio', async () => {
    const save = vi.fn(async () => {});
    render(<DocumentClassificationDialog document={{ ...target, temporary: true, category: 'OTROS' }} documents={[]} onClose={vi.fn()} onSave={save} />);
    expect(screen.queryByLabelText('Estado documental')).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole('combobox', { name: 'Tipo de este documento' }), { target: { value: 'TARJETA_RESIDENTE' } });
    fireEvent.click(screen.getByRole('button', { name: 'Guardar clasificación' }));
    await waitFor(() => expect(save).toHaveBeenCalledExactlyOnceWith('TARJETA_RESIDENTE', 'VIGENTE', undefined));
  });
});

import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { QuoteActSelector } from '../features/quotes/components/QuoteActSelector';
import type { Quote } from '../features/quotes/quotes.types';
const mocks = vi.hoisted(() => ({ list: vi.fn(), attach: vi.fn(), revise: vi.fn() }));
vi.mock('../features/quotes/quotes.service', () => ({ quotesService: { actTypes: mocks.list, attachAct: mocks.attach, reviseAct: mocks.revise } }));
const withSale = { id: 'q', actos: [{ id: 'rel-1', tipo_acto_id: 'a1', orden: 0, tipo_acto: { id: 'a1', nombre: 'Compraventa QA' } }] } as Quote;
describe('Selección de acto en Cotización directa', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.list.mockResolvedValue([{ id: 'a1', nombre: 'Compraventa QA' }, { id: 'a2', nombre: 'Donación QA' }]);
  });
  it('busca y vincula un acto existente sin crear uno nuevo ni necesitar Prospecto', async () => {
    mocks.attach.mockResolvedValue({ idempotent: false });
    const saved = vi.fn(), user = userEvent.setup();
    render(<QuoteActSelector quote={{ id: 'q', actos: [], prospecto_id: null } as unknown as Quote} canEdit onSaved={saved} />);
    await screen.findByRole('option', { name: 'Compraventa QA' });
    await user.type(screen.getByLabelText('Buscar acto existente'), 'compra');
    expect(screen.queryByRole('option', { name: 'Donación QA' })).not.toBeInTheDocument();
    await user.selectOptions(screen.getByLabelText('Acto del catálogo'), 'a1');
    await user.click(screen.getByRole('button', { name: 'Agregar acto a la cotización' }));
    await waitFor(() => expect(saved).toHaveBeenCalledTimes(1)); expect(mocks.attach).toHaveBeenCalledWith('q', 'a1');
  });
  it('no modifica al cancelar y conserva el formulario para corregir un conflicto', async () => {
    mocks.revise.mockRejectedValueOnce(new Error('Ese acto ya está en la cotización.'));
    const saved = vi.fn(), user = userEvent.setup();
    render(<QuoteActSelector quote={withSale} canEdit onSaved={saved} />);
    await user.click(screen.getByRole('button', { name: 'Quitar Compraventa QA' }));
    await user.click(screen.getByRole('button', { name: 'Cancelar' }));
    expect(mocks.revise).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Cambiar Compraventa QA' }));
    await user.selectOptions(screen.getByLabelText('Acto del catálogo'), 'a2');
    await user.click(screen.getByRole('button', { name: 'Confirmar cambio' }));
    expect(mocks.revise).toHaveBeenCalledWith('q', 'rel-1', { action: 'REEMPLAZAR', tipo_acto_id: 'a2' });
    expect(await screen.findByRole('alert')).toHaveTextContent('Ese acto ya está en la cotización.');
    expect(screen.getByLabelText('Acto del catálogo')).toHaveValue('a2');
    expect(saved).not.toHaveBeenCalled();
  });
  it('presenta los actos en modo de sólo lectura sin cargar opciones de edición', () => {
    render(<QuoteActSelector quote={withSale} canEdit={false} onSaved={vi.fn()} />);
    expect(screen.getByText('Compraventa QA')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(mocks.list).not.toHaveBeenCalled();
  });
});

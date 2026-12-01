import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SpousePanel } from '../features/comparecientes/components/SpousePanel';

const api = vi.hoisted(() => ({ spouse: vi.fn(), updateSpouse: vi.fn(), list: vi.fn() }));
vi.mock('../features/comparecientes/comparecientes.service', () => ({ comparecientesService: api }));
const empty = { state: 'SIN_VINCULO', relation_id: null, spouse: null };
const linked = { state: 'VINCULADO', relation_id: 'relation-1', spouse: { id: 'pf-2', nombre: 'Persona sintética', can_read_identity: true, identificacion: { tipo_identificacion: 'INE', numero: 'QA-1' } } };
const mount = (canWrite: boolean) => render(<MemoryRouter><SpousePanel id="pf-1" canWrite={canWrite} /></MemoryRouter>);

describe('Ficha física — cónyuge', () => {
  beforeEach(() => vi.resetAllMocks());

  it('busca fichas físicas, vincula una y retira el vínculo previa confirmación', async () => {
    api.spouse.mockResolvedValue(empty);
    api.list.mockResolvedValue({ data: [{ id: 'pf-1', tipo_persona: 'FISICA', nombre: 'Ficha actual' }, { id: 'pf-2', tipo_persona: 'FISICA', nombre: 'Persona sintética' }, { id: 'pm-1', tipo_persona: 'MORAL', nombre: 'Empresa sintética' }] });
    api.updateSpouse.mockResolvedValueOnce(linked).mockResolvedValueOnce(empty);
    const user = userEvent.setup();
    mount(true);
    expect(api.spouse).not.toHaveBeenCalled();
    await user.click(screen.getByText('Cónyuge e identificación'));
    await user.type(await screen.findByRole('textbox', { name: 'Buscar persona física existente' }), 'Pers');
    const picker = await screen.findByRole('combobox', { name: 'Ficha del cónyuge' });
    expect(screen.queryByRole('option', { name: 'Ficha actual' })).not.toBeInTheDocument();
    expect(screen.queryByRole('option', { name: 'Empresa sintética' })).not.toBeInTheDocument();
    await user.selectOptions(picker, 'pf-2');
    await user.click(screen.getByRole('button', { name: 'Vincular cónyuge' }));
    expect(await screen.findByRole('link', { name: 'Persona sintética' })).toHaveAttribute('href', '/comparecientes/pf-2');
    expect(screen.getByText('INE · QA-1')).toBeVisible();
    expect(api.updateSpouse).toHaveBeenNthCalledWith(1, 'pf-1', { operation: 'LINK', compareciente_id: 'pf-2' });
    await user.click(screen.getByRole('button', { name: 'Retirar vínculo' }));
    expect(api.updateSpouse).toHaveBeenCalledTimes(1);
    await user.click(screen.getByRole('button', { name: 'Confirmar retiro' }));
    expect(await screen.findByText(/Vínculo retirado/)).toBeVisible();
    expect(api.updateSpouse).toHaveBeenNthCalledWith(2, 'pf-1', { operation: 'UNLINK', relation_id: 'relation-1' });
  });

  it('oculta identificación restringida y no muestra controles de edición en sólo lectura', async () => {
    api.spouse.mockResolvedValue({ ...linked, spouse: { ...linked.spouse, can_read_identity: false, identificacion: null } });
    mount(false);
    await userEvent.click(screen.getByText('Cónyuge e identificación'));
    expect(await screen.findByText(/No tienes permiso para consultar la identificación/)).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Retirar vínculo' })).not.toBeInTheDocument();
    expect(api.updateSpouse).not.toHaveBeenCalled();
  });
});

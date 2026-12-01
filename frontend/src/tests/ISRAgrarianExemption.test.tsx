import { useState } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it } from 'vitest';
import { ISRAgrarianExemption } from '../features/isr/ISRAgrarianExemption';
import type { ISRDocumentLink, ISRV3Party } from '../features/isr/isr.types';

const seller: ISRV3Party = { id: 'vendor', name: 'Persona QA', role: 'ENAJENANTE', subjectType: 'PF', nationalityCode: 'MX', fiscalResidence: 'MEXICO', percentage: '100' };
const document = (id: string, estatus: ISRDocumentLink['estatus']): ISRDocumentLink => ({ id: `link-${id}`, documento_id: id, estatus,
  documento: { id, nombre_original: `${id}.pdf`, mime_type: 'application/pdf', size_bytes: 100, fecha_carga: '2026-11-01' } });
const files = [document('titulo', 'ACTIVO'), document('instrumento', 'ACTIVO'), document('histórico', 'INACTIVO')];

function Harness({ date = '2026-11-11', documents = files }: { date?: string; documents?: ISRDocumentLink[] }) {
  const [review, setReview] = useState<ISRV3Party['agrarianExemption']>();
  return <ISRAgrarianExemption party={{ ...seller, agrarianExemption: review }} operationDate={date} documents={documents} disabled={false} onChange={setReview} />;
}

it('retiene pendiente sin evidencias, admite conclusión ordinaria e invalida la acreditada al cambiar fecha o soporte', async () => {
  const user = userEvent.setup(); const view = render(<Harness />);
  expect(screen.queryByLabelText('Conclusión de la revisión')).not.toBeInTheDocument();
  await user.click(screen.getByLabelText('Revisar exención agraria'));
  expect(screen.getByRole('option', { name: 'Exención acreditada' })).toBeDisabled();
  expect(screen.queryByRole('option', { name: 'histórico.pdf' })).not.toBeInTheDocument();
  await user.selectOptions(screen.getByLabelText('Tipo de derecho que se transmite'), 'DERECHOS_PARCELARIOS');
  await user.selectOptions(screen.getByLabelText('Certificado o título agrario'), 'titulo');
  await user.selectOptions(screen.getByLabelText('Instrumento de transmisión'), 'instrumento');
  for (const name of [/acredita la titularidad/, /primera transmisión por ese titular/, /formalizada ante fedatario/, /legislación agraria aplicable/]) {
    await user.click(screen.getByRole('checkbox', { name }));
  }
  await user.selectOptions(screen.getByLabelText('Conclusión de la revisión'), 'ACREDITADA');
  expect(screen.getByLabelText('Conclusión de la revisión')).toHaveValue('ACREDITADA');
  view.rerender(<Harness date="2026-11-12" />);
  expect(screen.getByText(/Reconfirma para volver/)).toBeVisible();
  expect(screen.getByLabelText('Conclusión de la revisión')).toHaveValue('POR_REVISAR');
  await user.selectOptions(screen.getByLabelText('Conclusión de la revisión'), 'ACREDITADA');
  view.rerender(<Harness date="2026-11-12" documents={files.slice(0, 1)} />);
  expect(screen.getByRole('option', { name: 'Exención acreditada' })).toBeDisabled();
  await user.selectOptions(screen.getByLabelText('Conclusión de la revisión'), 'NO_ACREDITADA');
  expect(screen.getByLabelText('Conclusión de la revisión')).toHaveValue('NO_ACREDITADA');
});

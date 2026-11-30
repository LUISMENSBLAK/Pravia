import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { describe, expect, it, vi } from 'vitest';
import { AssistantProvider, useAssistant } from '../features/assistant/AssistantProvider';
import type { AssistantService } from '../features/assistant/assistant.service';
import type { AssistantAttachment, AssistantConversation, AssistantReply, AssistantSuggestion } from '../features/assistant/assistant.types';
import { AssistantLayer } from '../features/assistant/components/AssistantLayer';
import { PraviaAiCard } from '../features/my-day/components/PraviaAiCard';
import appShellCss from '../components/layout/AppShell.module.css?inline';

const apiRequestMock = vi.hoisted(() => vi.fn());
vi.mock('../services/api/client', async (importOriginal) => ({
  ...await importOriginal<typeof import('../services/api/client')>(),
  apiRequest: apiRequestMock,
}));

const suggestion: AssistantSuggestion = {
  id: 'suggestion-1', type: 'missing-requirements', title: 'Requisitos pendientes',
  message: 'Encontré requisitos pendientes antes de la firma.', reason: 'La firma está próxima.', priority: 'high',
  entity: { type: 'expediente', id: 'file-1', label: 'Expediente' },
  cta: { label: 'Revisar', prompt: 'Revisar requisitos pendientes.' }, timestamp: '2026-08-12T10:00:00Z',
};

const conversation: AssistantConversation = {
  id: 'conversation-1', title: 'Nueva conversación', status: 'ACTIVE', last_message_at: '2026-08-12T10:00:00Z',
  message_count: 0, created_at: '2026-08-12T10:00:00Z', updated_at: '2026-08-12T10:00:00Z',
};
const attachment: AssistantAttachment = {
  id: 'attachment-1', source: 'TEMPORARY_UPLOAD', original_name: 'archivo.pdf', mime_type: 'application/pdf', size_bytes: 10,
  status: 'AVAILABLE', expires_at: '2026-09-12T10:00:00Z', created_at: '2026-08-12T10:00:00Z',
};

const makeService = (overrides: Partial<AssistantService> = {}): AssistantService => ({
  getSuggestions: vi.fn(async () => []),
  sendMessage: vi.fn(async (): Promise<AssistantReply> => ({ status: 'idle', message: 'Respuesta disponible.' })),
  confirmAction: vi.fn(async (): Promise<AssistantReply> => ({ status: 'success', message: 'Acción completada correctamente.' })),
  submitCollection: vi.fn(async (): Promise<AssistantReply> => ({ status: 'confirmation-required', message: 'Revisa la acción antes de confirmarla.' })),
  dismissSuggestion: vi.fn(async () => undefined),
  snoozeSuggestion: vi.fn(async () => undefined),
  createConversation: vi.fn(async () => conversation),
  listConversations: vi.fn(async () => []),
  getConversation: vi.fn(async () => ({ ...conversation, messages: [], attachments: [] })),
  renameConversation: vi.fn(async (_id, title) => ({ ...conversation, title })),
  archiveConversation: vi.fn(async (): Promise<AssistantConversation> => ({ ...conversation, status: 'ARCHIVED' })),
  trashConversation: vi.fn(async (): Promise<AssistantConversation> => ({ ...conversation, status: 'TRASHED' })),
  restoreConversation: vi.fn(async () => conversation),
  uploadAttachment: vi.fn(async () => attachment),
  archiveAttachment: vi.fn(async (): Promise<AssistantAttachment> => ({ ...attachment, status: 'ARCHIVED' })),
  transcribeAttachment: vi.fn(async () => ({ attachmentId: 'attachment-1', transcript: 'Texto transcrito.' })),
  ...overrides,
});

function ContextProbe() {
  const { context } = useAssistant();
  const location = useLocation();
  const navigate = useNavigate();
  return <><output data-testid="context">{context.module}:{context.entityId ?? 'none'}:{location.pathname}</output><button onClick={() => navigate('/expedientes/abc-123')}>Cambiar contexto</button></>;
}

function VoiceProbe() {
  const assistant = useAssistant();
  return <><output data-testid="voice-draft">{assistant.draft}</output><button type="button" onClick={() => void assistant.transcribeAudio(new File(['audio'], 'voz.webm', { type: 'audio/webm' }))}>Transcribir prueba</button></>;
}

const renderAssistant = (service = makeService(), extra?: React.ReactNode) => render(
  <MemoryRouter initialEntries={['/mi-dia']}>
    <AssistantProvider service={service}>{extra}<AssistantLayer /></AssistantProvider>
  </MemoryRouter>,
);

describe('PRAVIA IA global', () => {
  it('conecta la tarjeta de Mi Dia con el asistente y respeta el permiso financiero', async () => {
    const user = userEvent.setup();
    const { unmount } = renderAssistant(makeService(), <PraviaAiCard canViewFinance={false} />);
    expect(screen.getByRole('button', { name: 'Resumen financiero' })).toBeDisabled();
    await user.click(screen.getByRole('button', { name: 'Buscar expediente' }));
    expect(await screen.findByRole('dialog', { name: 'PRAVIA IA' })).toBeInTheDocument();
    expect(screen.getByLabelText('Pregúntame algo...')).toHaveValue('Ayúdame a buscar un expediente.');
    unmount();

    renderAssistant(makeService(), <PraviaAiCard canViewFinance />);
    const finance = screen.getByRole('button', { name: 'Resumen financiero' });
    expect(finance).toBeEnabled();
    await user.click(finance);
    expect(await screen.findByRole('dialog', { name: 'PRAVIA IA' })).toBeInTheDocument();
    expect(screen.getByLabelText('Pregúntame algo...')).toHaveValue('Muéstrame el resumen financiero disponible.');
  });

  it('reserva un dock móvil real para que el búho no cubra contenido', () => {
    expect(appShellCss).toMatch(/grid-template-rows:\s*var\(--topbar-height\)\s+minmax\(0,\s*1fr\)\s+calc\(var\(--assistant-mobile-dock-height\)\s*\+\s*env\(safe-area-inset-bottom\)\)/);
    expect(appShellCss).toMatch(/workspace[^\{]*\{\s*height:\s*auto;\s*min-height:\s*0;\s*overflow-x:\s*hidden;\s*overflow-y:\s*auto/);
  });

  it('abre y cierra el drawer global, incluyendo ESC', async () => {
    const user = userEvent.setup();
    renderAssistant();
    await user.click(screen.getByRole('button', { name: 'Abrir PRAVIA IA' }));
    expect(await screen.findByRole('dialog', { name: 'PRAVIA IA' })).toBeInTheDocument();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    const launcher = screen.getByRole('button', { name: 'Abrir PRAVIA IA' });
    await waitFor(() => expect(launcher).toHaveFocus());
    await user.click(launcher);
    await screen.findByRole('dialog', { name: 'PRAVIA IA' });
    await user.click(screen.getByRole('button', { name: 'Cerrar PRAVIA IA' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('resuelve cambios de ruta y entidad sin usarlos como autorización', async () => {
    const user = userEvent.setup();
    renderAssistant(makeService(), <ContextProbe />);
    expect(screen.getByTestId('context')).toHaveTextContent('mi-dia:none:/mi-dia');
    await user.click(screen.getByRole('button', { name: 'Cambiar contexto' }));
    expect(screen.getByTestId('context')).toHaveTextContent('expedientes:abc-123:/expedientes/abc-123');
  });

  it('precarga las quick actions según el contexto', async () => {
    const user = userEvent.setup();
    renderAssistant();
    await user.click(screen.getByRole('button', { name: 'Abrir PRAVIA IA' }));
    await user.click(screen.getByRole('button', { name: '¿Qué urge hoy?' }));
    expect(screen.getByLabelText('Pregúntame algo...')).toHaveValue('¿Qué requiere mi atención hoy?');
  });

  it('hace crecer el composer y activa scroll interno después de varias líneas', async () => {
    const user = userEvent.setup();
    renderAssistant();
    await user.click(screen.getByRole('button', { name: 'Abrir PRAVIA IA' }));
    const composer = screen.getByLabelText('Pregúntame algo...');
    Object.defineProperty(composer, 'scrollHeight', { configurable: true, get: () => 148 });
    await user.type(composer, 'Primera línea{shift>}{enter}{/shift}Segunda línea{shift>}{enter}{/shift}Tercera línea');
    expect(composer).toHaveStyle({ height: '116px', overflowY: 'auto' });
  });

  it('descarta una sugerencia y comunica la decisión al adapter', async () => {
    const service = makeService({ getSuggestions: vi.fn(async () => [suggestion]) });
    const user = userEvent.setup();
    renderAssistant(service);
    expect(await screen.findByLabelText('Sugerencia contextual de PRAVIA IA')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Descartar sugerencia' }));
    expect(screen.queryByLabelText('Sugerencia contextual de PRAVIA IA')).not.toBeInTheDocument();
    expect(service.dismissSuggestion).toHaveBeenCalledWith('suggestion-1', expect.objectContaining({ module: 'mi-dia' }));
  });

  it('muestra el estado thinking mientras espera una respuesta', async () => {
    const service = makeService({ sendMessage: vi.fn(() => new Promise<AssistantReply>(() => undefined)) });
    const user = userEvent.setup();
    renderAssistant(service);
    await user.click(screen.getByRole('button', { name: 'Abrir PRAVIA IA' }));
    await user.type(screen.getByLabelText('Pregúntame algo...'), 'Revisa mi día');
    await user.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
    expect(screen.getByRole('status')).toHaveTextContent('Revisando la información…');
  });

  it('representa processing, success y error con mensajes humanos', async () => {
    const user = userEvent.setup();
    const processing = makeService({ sendMessage: vi.fn(async (): Promise<AssistantReply> => ({ status: 'processing', processLabel: 'Consultando agenda…' })) });
    const first = renderAssistant(processing);
    await user.click(screen.getByRole('button', { name: 'Abrir PRAVIA IA' }));
    await user.type(screen.getByLabelText('Pregúntame algo...'), 'Agenda');
    await user.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
    expect(await screen.findByText('Consultando agenda…')).toBeInTheDocument();
    first.unmount();

    const success = makeService({ sendMessage: vi.fn(async (): Promise<AssistantReply> => ({ status: 'success', message: 'Tarea creada correctamente.' })) });
    const second = renderAssistant(success);
    await user.click(screen.getByRole('button', { name: 'Abrir PRAVIA IA' }));
    await user.type(screen.getByLabelText('Pregúntame algo...'), 'Crear tarea');
    await user.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
    expect(await screen.findByText('Tarea creada correctamente.')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Acción completada.');
    second.unmount();

    const failure = makeService({ sendMessage: vi.fn(async () => { throw new Error('HTTP 500'); }) });
    renderAssistant(failure);
    await user.click(screen.getByRole('button', { name: 'Abrir PRAVIA IA' }));
    await user.type(screen.getByLabelText('Pregúntame algo...'), 'Consulta');
    await user.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No pude completar esa consulta.');
    expect(screen.queryByText(/HTTP 500|endpoint|stack/i)).not.toBeInTheDocument();
  });

  it('Reintentar repite la consulta fallida y muestra la respuesta real', async () => {
    const sendMessage = vi.fn()
      .mockRejectedValueOnce(new Error('provider unavailable'))
      .mockResolvedValueOnce({ status: 'success', message: 'Tienes dos pendientes reales.' });
    const service = makeService({ sendMessage });
    const user = userEvent.setup();
    renderAssistant(service);
    await user.click(screen.getByRole('button', { name: 'Abrir PRAVIA IA' }));
    await user.type(screen.getByLabelText('Pregúntame algo...'), 'Muéstrame mis pendientes de hoy.');
    await user.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
    await user.click(await screen.findByRole('button', { name: 'Reintentar' }));
    expect(await screen.findByText('Tienes dos pendientes reales.')).toBeInTheDocument();
    expect(sendMessage).toHaveBeenCalledTimes(2);
    expect(sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'Muéstrame mis pendientes de hoy.' }), expect.any(AbortSignal));
    expect(sendMessage.mock.calls[1][0].clientMessageId).toBe(sendMessage.mock.calls[0][0].clientMessageId);
  });

  it('Ver cambios navega al registro y conserva el chat al volver a abrir', async () => {
    const user = userEvent.setup();
    renderAssistant(makeService({ sendMessage: vi.fn(async (): Promise<AssistantReply> => ({ status: 'success', message: 'Proyecto listo.', sources: [{ id: 'result', type: 'Resultado', label: 'Ver cambios', reference: '/expedientes/case-1#proyecto' }] })) }), <ContextProbe />);
    await user.click(screen.getByRole('button', { name: 'Abrir PRAVIA IA' }));
    await user.type(screen.getByLabelText('Pregúntame algo...'), 'Genera el proyecto');
    await user.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
    await user.click(await screen.findByRole('link', { name: 'Ver cambios' }));
    expect(screen.getByTestId('context')).toHaveTextContent('/expedientes/case-1');
    expect(screen.queryByRole('dialog', { name: 'PRAVIA IA' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Abrir PRAVIA IA' }));
    expect(await screen.findByText('Proyecto listo.')).toBeInTheDocument();
  });

  it('oculta pendientes sin resolverlos y mantiene la preferencia al volver a abrir el Búho', async () => {
    const user = userEvent.setup();
    const listAlerts = vi.fn(async () => [{ id: 'alerta', severity: 'IMPORTANT' as const, state: 'OPEN' as const, title: 'Cotejar expediente', source_type: 'QA' }]);
    renderAssistant(makeService({ listAlerts }));
    await user.click(screen.getByRole('button', { name: 'Abrir PRAVIA IA' }));
    expect(await screen.findByText('Cotejar expediente')).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Ocultar pendientes' }));
    expect(screen.getByText('Cotejar expediente')).not.toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Cerrar PRAVIA IA' }));
    await user.click(screen.getByRole('button', { name: 'Abrir PRAVIA IA' }));
    await user.click(await screen.findByRole('button', { name: 'Mostrar pendientes' }));
    expect(await screen.findByText('Cotejar expediente')).toBeVisible();
  });

  it('muestra historial privado archivado y permite restaurarlo', async () => {
    const archived: AssistantConversation = { ...conversation, id: 'conversation-archived', title: 'Revisión de escritura', status: 'ARCHIVED', message_count: 4 };
    const listConversations = vi.fn(async (status = 'ACTIVE') => status === 'ARCHIVED' ? [archived] : []);
    const restoreConversation = vi.fn(async () => ({ ...archived, status: 'ACTIVE' as const }));
    const user = userEvent.setup();
    renderAssistant(makeService({ listConversations, restoreConversation }));
    await user.click(screen.getByRole('button', { name: 'Abrir PRAVIA IA' }));
    await user.click(screen.getByRole('button', { name: 'Ver historial de conversaciones' }));
    await user.click(screen.getByRole('tab', { name: 'Archivadas' }));
    expect(await screen.findByText('Revisión de escritura')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Restaurar Revisión de escritura' }));
    expect(restoreConversation).toHaveBeenCalledWith('conversation-archived');
  });

  it('distingue los adjuntos temporales de un documento oficial antes de enviarlos', async () => {
    const service = makeService();
    const user = userEvent.setup();
    const view = renderAssistant(service);
    await user.click(screen.getByRole('button', { name: 'Abrir PRAVIA IA' }));
    const input = view.container.querySelector<HTMLInputElement>('input[type="file"]');
    expect(input).not.toBeNull();
    await user.upload(input!, new File(['archivo'], 'identificacion.pdf', { type: 'application/pdf' }));
    expect(await screen.findByText('Temporal · no forma parte del expediente')).toBeInTheDocument();
    await user.type(screen.getByLabelText('Pregúntame algo...'), 'Revisa este documento.');
    await user.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
    await waitFor(() => expect(service.sendMessage).toHaveBeenCalledWith(expect.objectContaining({ attachmentIds: ['attachment-1'] }), expect.any(AbortSignal)));
  });

  it('mantiene una sola conversación al cargar varios archivos en secuencia', async () => {
    const createConversation = vi.fn(async () => {
      await Promise.resolve();
      return conversation;
    });
    const uploadAttachment = vi.fn(async (_conversationId: string, file: File) => ({
      ...attachment, id: `attachment-${file.name}`, original_name: file.name,
    }));
    const service = makeService({ createConversation, uploadAttachment });
    const user = userEvent.setup();
    const view = renderAssistant(service);
    await user.click(screen.getByRole('button', { name: 'Abrir PRAVIA IA' }));
    const input = view.container.querySelector<HTMLInputElement>('input[type="file"][multiple]');
    await user.upload(input!, [
      new File(['pdf'], 'uno.pdf', { type: 'application/pdf' }),
      new File(['xml'], 'dos.xml', { type: 'application/xml' }),
      new File(['zip'], 'tres.zip', { type: 'application/zip' }),
    ]);
    await screen.findByText('tres.zip');
    expect(createConversation).toHaveBeenCalledTimes(1);
    expect(uploadAttachment).toHaveBeenCalledTimes(3);
    expect(uploadAttachment.mock.calls.map(([conversationId]) => conversationId)).toEqual([
      conversation.id, conversation.id, conversation.id,
    ]);
  });

  it('marca como abandonados los adjuntos pendientes al iniciar otra conversación', async () => {
    const service = makeService();
    const user = userEvent.setup();
    const view = renderAssistant(service);
    await user.click(screen.getByRole('button', { name: 'Abrir PRAVIA IA' }));
    const input = view.container.querySelector<HTMLInputElement>('input[type="file"]');
    await user.upload(input!, new File(['archivo'], 'temporal.pdf', { type: 'application/pdf' }));
    await screen.findByText('Temporal · no forma parte del expediente');
    await user.click(screen.getByRole('button', { name: 'Nueva conversación' }));
    await waitFor(() => expect(service.archiveAttachment).toHaveBeenCalledWith(conversation.id, attachment.id));
  });

  it('coloca la transcripción de voz en el borrador para revisión humana antes de enviar', async () => {
    const service = makeService();
    const user = userEvent.setup();
    renderAssistant(service, <VoiceProbe />);
    await user.click(screen.getByRole('button', { name: 'Transcribir prueba' }));
    expect(await screen.findByTestId('voice-draft')).toHaveTextContent('Texto transcrito.');
    expect(service.sendMessage).not.toHaveBeenCalled();
  });

  it('explica humanamente cuando el navegador no permite usar el micrófono', async () => {
    const user = userEvent.setup();
    renderAssistant();
    await user.click(screen.getByRole('button', { name: 'Abrir PRAVIA IA' }));
    await user.click(screen.getByRole('button', { name: 'Grabar mensaje de voz' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('No pude acceder al micrófono');
  });

  it('envía historial acotado para un follow-up contextual', async () => {
    const sendMessage = vi.fn()
      .mockResolvedValueOnce({ status: 'idle', message: 'EXP-1 y EXP-2 requieren atención.' })
      .mockResolvedValueOnce({ status: 'idle', message: 'EXP-1 es el urgente.' });
    const user = userEvent.setup();
    renderAssistant(makeService({ sendMessage }));
    await user.click(screen.getByRole('button', { name: 'Abrir PRAVIA IA' }));
    const composer = screen.getByLabelText('Pregúntame algo...');
    await user.type(composer, '¿Qué expedientes requieren atención?');
    await user.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
    expect(await screen.findByText('EXP-1 y EXP-2 requieren atención.')).toBeInTheDocument();
    await user.type(composer, 'Solo enséñame los urgentes.');
    await user.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
    await screen.findByText('EXP-1 es el urgente.');
    expect(sendMessage).toHaveBeenLastCalledWith(expect.objectContaining({
      message: 'Solo enséñame los urgentes.',
      history: [
        expect.objectContaining({ role: 'user', content: '¿Qué expedientes requieren atención?' }),
        expect.objectContaining({ role: 'assistant', content: 'EXP-1 y EXP-2 requieren atención.' }),
      ],
    }), expect.any(AbortSignal));
  });

  it('TEST 10 mantiene el input accesible y no corta una respuesta larga', async () => {
    const content = Array.from({ length: 35 }, (_value, index) => `## Bloque ${index + 1}\n\n- Resultado ${index + 1}`).join('\n\n');
    const user = userEvent.setup();
    renderAssistant(makeService({ sendMessage: vi.fn(async (): Promise<AssistantReply> => ({ status: 'idle', message: content })) }));
    await user.click(screen.getByRole('button', { name: 'Abrir PRAVIA IA' }));
    const composer = screen.getByLabelText('Pregúntame algo...');
    await user.type(composer, 'Dame un resumen completo.');
    await user.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
    expect(await screen.findByText('Resultado 35')).toBeInTheDocument();
    expect(composer).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Enviar mensaje' })).toBeInTheDocument();
  });

  it('exige confirmación antes de llamar a una acción sensible', async () => {
    const confirmation = { id: 'confirm-1', title: 'Preparar una cita', summary: 'Revisa los datos antes de continuar.', details: [{ label: 'Expediente', value: 'Referencia del backend' }] };
    const service = makeService({ sendMessage: vi.fn(async (): Promise<AssistantReply> => ({ status: 'confirmation-required', message: 'Voy a preparar una cita con estos datos:', confirmation })) });
    const user = userEvent.setup();
    renderAssistant(service);
    await user.click(screen.getByRole('button', { name: 'Abrir PRAVIA IA' }));
    await user.type(screen.getByLabelText('Pregúntame algo...'), 'Preparar cita');
    await user.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
    expect(await screen.findByLabelText('Confirmación requerida')).toBeInTheDocument();
    expect(service.confirmAction).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Confirmar' }));
    await waitFor(() => expect(service.confirmAction).toHaveBeenCalledWith('confirm-1', 'conversation-1', expect.objectContaining({ module: 'mi-dia' }), expect.any(AbortSignal)));
  });

  it('convierte datos faltantes en un formulario accesible y los devuelve al motor canónico', async () => {
    const collection = {
      actionKey: 'agenda.event.create', title: 'Crear una cita o evento en Agenda.',
      description: 'Completa únicamente los datos faltantes.',
      fields: [
        { name: 'fecha_inicio', label: 'Fecha y hora', type: 'text' as const, required: true },
        { name: 'tipo', label: 'Tipo', type: 'select' as const, required: false, options: [{ value: 'CITA', label: 'Cita' }] },
        { name: 'document_ids', label: 'Documentos', type: 'multiline' as const, required: false },
      ],
    };
    const submitCollection = vi.fn(async (): Promise<AssistantReply> => ({ status: 'confirmation-required', message: 'Revisa la acción.', confirmation: { id: 'confirm-form', title: 'Crear cita', details: [] } }));
    const service = makeService({
      sendMessage: vi.fn(async (): Promise<AssistantReply> => ({ status: 'idle', message: 'Necesito fecha y hora.', collection })),
      submitCollection,
    });
    const user = userEvent.setup();
    renderAssistant(service);
    await user.click(screen.getByRole('button', { name: 'Abrir PRAVIA IA' }));
    await user.type(screen.getByLabelText('Pregúntame algo...'), 'Crea una cita');
    await user.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
    const form = await screen.findByRole('form', { name: 'Formulario operativo de PRAVIA IA' });
    await user.type(screen.getByLabelText('Fecha y hora *'), '2026-10-01T10:00:00-06:00');
    await user.selectOptions(screen.getByLabelText('Tipo'), 'CITA');
    await user.type(screen.getByLabelText('Documentos'), 'documento-1{enter}documento-2, documento-3');
    await user.click(within(form).getByRole('button', { name: 'Continuar' }));
    await waitFor(() => expect(submitCollection).toHaveBeenCalledWith(collection, {
      fecha_inicio: '2026-10-01T10:00:00-06:00', tipo: 'CITA', document_ids: ['documento-1', 'documento-2', 'documento-3'],
    }, 'conversation-1', expect.objectContaining({ module: 'mi-dia' }), expect.any(AbortSignal)));
    expect(await screen.findByLabelText('Confirmación requerida')).toBeInTheDocument();
  });

  it('restaura una confirmación pendiente al reabrir la conversación persistida', async () => {
    const pending = { id: 'confirm-persisted', title: 'Cancelar evento', details: [{ label: 'Motivo', value: 'Reprogramación' }] };
    const service = makeService({
      listConversations: vi.fn(async () => [conversation]),
      getConversation: vi.fn(async () => ({ ...conversation, messages: [], attachments: [], pending_confirmation: pending })),
    });
    const user = userEvent.setup();
    renderAssistant(service);
    await user.click(screen.getByRole('button', { name: 'Abrir PRAVIA IA' }));
    expect(await screen.findByLabelText('Confirmación requerida')).toBeInTheDocument();
    expect(screen.getByText('Cancelar evento')).toBeInTheDocument();
    expect(service.confirmAction).not.toHaveBeenCalled();
  });

  it('mantiene una conversación nueva aunque termine después la carga de la anterior', async () => {
    let resolveDetail!: (detail: Awaited<ReturnType<AssistantService['getConversation']>>) => void;
    const detail = new Promise<Awaited<ReturnType<AssistantService['getConversation']>>>((resolve) => { resolveDetail = resolve; });
    const pending = { id: 'confirm-stale', title: 'Acción anterior', details: [] };
    const service = makeService({
      listConversations: vi.fn(async () => [conversation]),
      getConversation: vi.fn(() => detail),
    });
    const user = userEvent.setup();
    renderAssistant(service);
    await user.click(screen.getByRole('button', { name: 'Abrir PRAVIA IA' }));
    await waitFor(() => expect(service.getConversation).toHaveBeenCalledWith(conversation.id));
    await user.click(screen.getByRole('button', { name: 'Nueva conversación' }));
    resolveDetail({ ...conversation, messages: [], attachments: [], pending_confirmation: pending });
    await Promise.resolve();
    await waitFor(() => expect(screen.getByLabelText('Pregúntame algo...')).toBeEnabled());
    expect(screen.queryByLabelText('Confirmación requerida')).not.toBeInTheDocument();
  });

  it('refresca la superficie visible después de una escritura confirmada por backend', async () => {
    const changed = vi.fn(); window.addEventListener('pravia:data-changed', changed);
    const service = makeService({ sendMessage: vi.fn(async (): Promise<AssistantReply> => ({ status: 'success', message: 'Evento creado.', refresh: 'agenda' })) });
    const user = userEvent.setup(); renderAssistant(service);
    await user.click(screen.getByRole('button', { name: 'Abrir PRAVIA IA' }));
    await user.type(screen.getByLabelText('Pregúntame algo...'), 'Agenda una cita mañana a las 10.');
    await user.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
    await screen.findByText('Evento creado.');
    expect(changed).toHaveBeenCalledWith(expect.objectContaining({ detail: expect.objectContaining({ scope: 'agenda', method: 'ACTION', path: '/agenda' }) }));
    window.removeEventListener('pravia:data-changed', changed);
  });

  it('abre una fuente documental autorizada en el visor y enfoca PRAVIA IA en ese documento', async () => {
    apiRequestMock.mockResolvedValueOnce({ url: 'https://storage.local/identificacion.txt' });
    const service = makeService({
      sendMessage: vi.fn(async (): Promise<AssistantReply> => ({
        status: 'idle',
        message: 'Encontré el documento solicitado.',
        sources: [{ id: 'source-1', type: 'Documento', entityId: 'document-1', label: 'identificacion.txt' }],
      })),
    });
    const user = userEvent.setup();
    renderAssistant(service, <ContextProbe />);
    await user.click(screen.getByRole('button', { name: 'Abrir PRAVIA IA' }));
    await user.type(screen.getByLabelText('Pregúntame algo...'), 'Busca la identificación.');
    await user.click(screen.getByRole('button', { name: 'Enviar mensaje' }));
    await user.click(await screen.findByText('Fuentes (1)'));
    await user.click(screen.getByRole('button', { name: 'Abrir' }));

    expect(apiRequestMock).toHaveBeenCalledWith('/documentos/document-1/url');
    expect(await screen.findByRole('dialog', { name: 'identificacion.txt' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Preguntar a IA' }));

    expect(screen.queryByRole('dialog', { name: 'identificacion.txt' })).not.toBeInTheDocument();
    expect(screen.getByTestId('context')).toHaveTextContent('mi-dia:document-1:/mi-dia');
    expect(screen.getByLabelText('Pregúntame algo...')).toHaveValue('¿Qué datos importantes ves en este documento?');
  });

  it('desactiva el movimiento del búho cuando el sistema lo solicita', () => {
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true, addEventListener: vi.fn(), removeEventListener: vi.fn() })));
    const { container } = renderAssistant();
    expect(container.querySelector('[data-motion="reduced"]')).toBeInTheDocument();
  });
});

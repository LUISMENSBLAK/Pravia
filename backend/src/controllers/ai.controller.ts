import { Request, Response } from 'express';
import prisma from '../config/prisma';
import { getOpenAIAssistantModelName, getOpenAIEscalationModelName, getOpenAIModelName } from '../services/openaiDocument.service';
import { AssistantToolError, assistantToolCatalog, executeAssistantTool, type AssistantToolName } from '../services/assistantTools.service';
import { AssistantChatError, sendAssistantMessage } from '../services/assistantChat.service';
import { prepareAssistantAttachmentContext } from '../services/assistantAttachmentContext.service';
import { AssistantConversationError, assistantConversationService } from '../services/assistantConversation.service';
import { AssistantTranscriptionError, transcribeAssistantAudio } from '../services/assistantTranscription.service';
import { recordAIFailure, recordAIUsages } from '../services/aiUsage.service';
import { logAudit } from '../utils/auditLogger';
import { AssistantActionError, assistantActionCatalog, cancelAssistantConfirmation, confirmAssistantAction, prepareOrExecuteAssistantAction } from '../services/assistantActions.service';
import { AssistantMemoryError, assistantMemoryService } from '../services/assistantMemory.service';
import { AssistantAlertError, assistantAlertService } from '../services/assistantAlert.service';
import { nextAssistantRetry, verifyAssistantRetry } from '../domain/assistantRetry';

const asNumber = (value: unknown) => Number.isFinite(Number(value)) ? Number(value) : 0;

function periodStart(value: unknown) {
  const now = new Date();
  const period = String(value || '30_DIAS').toUpperCase();
  if (period === 'HOY') return new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (period === 'ESTE_MES') return new Date(now.getFullYear(), now.getMonth(), 1);
  if (period === 'TODO') return new Date('2000-01-01T00:00:00');
  return new Date(now.getFullYear(), now.getMonth(), now.getDate() - 29);
}

export class AIController {
  static async listMemories(req: Request, res: Response) {
    try {
      if (!req.user) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: 'Inicia sesión para continuar.' });
      return res.json({ success: true, data: await assistantMemoryService.list(req.user, req.query as any) });
    } catch (error: any) { const status = error instanceof AssistantMemoryError ? error.status : 500; return res.status(status).json({ success: false, code: error?.code || 'AI_MEMORY_FAILED', error: status >= 500 ? 'No fue posible consultar la memoria controlada.' : error.message }); }
  }

  static async proposeMemory(req: Request, res: Response) {
    try {
      if (!req.user) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: 'Inicia sesión para continuar.' });
      return res.status(201).json({ success: true, data: await assistantMemoryService.propose(req.user, req.body || {}) });
    } catch (error: any) { const status = error instanceof AssistantMemoryError ? error.status : 500; return res.status(status).json({ success: false, code: error?.code || 'AI_MEMORY_FAILED', error: status >= 500 ? 'No fue posible registrar la propuesta de memoria.' : error.message }); }
  }

  static async decideMemory(req: Request, res: Response) {
    try {
      if (!req.user) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: 'Inicia sesión para continuar.' });
      return res.json({ success: true, data: await assistantMemoryService.decide(req.user, req.params.memoryId, req.body?.approved === true) });
    } catch (error: any) { const status = error instanceof AssistantMemoryError ? error.status : 500; return res.status(status).json({ success: false, code: error?.code || 'AI_MEMORY_FAILED', error: status >= 500 ? 'No fue posible revisar la memoria.' : error.message }); }
  }

  static async listAlerts(req: Request, res: Response) {
    try {
      if (!req.user) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: 'Inicia sesión para continuar.' });
      return res.json({ success: true, data: await assistantAlertService.list(req.user) });
    } catch { return res.status(500).json({ success: false, code: 'AI_ALERT_FAILED', error: 'No fue posible consultar el centro de acciones.' }); }
  }

  static async transitionAlert(req: Request, res: Response) {
    try {
      if (!req.user) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: 'Inicia sesión para continuar.' });
      const action = String(req.body?.action || '').toUpperCase() as 'ACKNOWLEDGE' | 'SNOOZE' | 'RESOLVE';
      if (!['ACKNOWLEDGE', 'SNOOZE', 'RESOLVE'].includes(action)) return res.status(400).json({ success: false, code: 'AI_ALERT_ACTION_INVALID', error: 'La acción de alerta no es válida.' });
      const until = req.body?.snoozed_until ? new Date(req.body.snoozed_until) : undefined;
      return res.json({ success: true, data: await assistantAlertService.transition(req.user, req.params.alertId, action, until) });
    } catch (error: any) { const status = error instanceof AssistantAlertError ? error.status : 500; return res.status(status).json({ success: false, code: error?.code || 'AI_ALERT_FAILED', error: status >= 500 ? 'No fue posible actualizar la alerta.' : error.message }); }
  }

  static async message(req: Request, res: Response) {
    let conversationId = '';
    let turnId = '';
    let attempt = 0;
    try {
      if (!req.user) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: 'Inicia sesión para continuar.' });
      const message = String(req.body?.message || '').trim();
      if (message.length < 2 || message.length > 2_000) {
        return res.status(400).json({ success: false, code: 'AI_MESSAGE_INVALID', error: 'Escribe una consulta de entre 2 y 2,000 caracteres.' });
      }
      const conversation = await assistantConversationService.ensureActive(req.user, String(req.body?.conversationId || '').trim() || undefined, {
        message,
        context: req.body?.context,
      });
      conversationId = conversation.id;
      const userMessage = await assistantConversationService.addUserMessage(req.user, conversation.id, {
        content: message,
        clientMessageId: req.body?.clientMessageId,
        context: req.body?.context,
      });
      turnId = userMessage.message.id;
      attempt = userMessage.duplicate ? verifyAssistantRetry(req.body?.attemptId, turnId) : 0;
      if (userMessage.message.content !== message) {
        return res.status(409).json({ success: false, code: 'AI_MESSAGE_RETRY_MISMATCH', error: 'Envía el texto editado como un mensaje nuevo en la misma conversación.' });
      }
      if (userMessage.duplicate) {
        const existingReply = await prisma.assistantMessage.findFirst({
          where: { conversation_id: conversation.id, role: 'ASSISTANT', status: 'COMPLETE', in_reply_to_message_id: userMessage.message.id },
        });
        if (existingReply) return res.json({
          status: 'success', message: existingReply.content, sources: existingReply.sources || undefined,
          conversationId: conversation.id, messageId: existingReply.id, duplicate: true,
        });
      }
      if (!userMessage.duplicate || attempt) {
        await assistantConversationService.linkAttachmentsToMessage(req.user, conversation.id, userMessage.message.id, req.body?.attachmentIds);
      }
      const attachmentIds = await assistantConversationService.contextualAttachmentIds(req.user, conversation.id, message, req.body?.attachmentIds);
      const [history, attachmentData] = await Promise.all([
        assistantConversationService.history(req.user, conversation.id, userMessage.message.id),
        prepareAssistantAttachmentContext(req.user, conversation.id, attachmentIds, `assistant-attachment:${userMessage.message.id}${attempt ? `:retry-${attempt}` : ''}`),
      ]);
      const actionState = await assistantConversationService.actionState(req.user, conversation.id);
      const preferenceReader = (prisma as any).userPreference?.findUnique;
      const preference = typeof preferenceReader === 'function'
        ? await preferenceReader.call((prisma as any).userPreference, { where: { user_id: req.user.id }, select: { timezone: true } })
        : null;
      const reply = await sendAssistantMessage(
        {
          message: req.body?.message,
          context: req.body?.context,
          suggestionId: req.body?.suggestionId,
          history: history.messages,
          historySummary: history.summary,
          attachmentContext: attachmentData.context,
          timezone: preference?.timezone,
          conversationId: conversation.id,
          messageId: userMessage.message.id,
          ...(attempt ? { providerAttempt: `retry-${attempt}` } : {}),
          attachmentIds,
          attachmentFacts: attachmentData.facts,
          actionState: actionState?.status === 'COLLECTING' || actionState?.status === 'AWAITING_CONFIRMATION' ? actionState : undefined,
        },
        req.user,
        req.correlationId || crypto.randomUUID(),
      );
      const providerOperationId = `assistant-chat:${userMessage.message.id}:${req.correlationId || crypto.randomUUID()}`;
      const assistantMessage = await assistantConversationService.addAssistantMessage(req.user, conversation.id, {
        content: reply.message,
        sources: reply.sources,
        providerResponseId: reply.providerResponseId,
        model: reply.model,
        promptVersion: reply.promptVersion,
        inReplyToMessageId: userMessage.message.id,
      });
      await Promise.all([
        recordAIUsages([...(attachmentData.usages || []), ...(reply.usage || [])], {
          operacion: 'ASSISTANT_CHAT', usuarioId: req.user.id, assistantConversationId: conversation.id,
          organizationId: req.user.organizationId, operationId: providerOperationId,
          expedienteId: req.body?.context?.entityType === 'expediente' ? req.body?.context?.entityId : undefined,
          metadata: { module: req.body?.context?.module || null, attachment_count: Array.isArray(req.body?.attachmentIds) ? req.body.attachmentIds.length : 0 },
        }).catch(() => undefined),
        assistantConversationService.refreshExtractiveSummary(req.user, conversation.id),
        logAudit(req.user.id, 'AI_CONVERSATION_MESSAGE', 'AssistantConversation', conversation.id, {
          message_id: assistantMessage.id,
          attachment_count: Array.isArray(req.body?.attachmentIds) ? req.body.attachmentIds.length : 0,
          correlation_id: req.correlationId,
        }),
      ]);
      const { usage: _usage, providerResponseId: _providerResponseId, model: _model, promptVersion: _promptVersion, ...publicReply } = reply;
      return res.json({ ...publicReply, conversationId: conversation.id, messageId: assistantMessage.id });
    } catch (error: any) {
      const known = error instanceof AssistantChatError || error instanceof AssistantConversationError;
      const status = known ? error.status : 500;
      if (req.user && conversationId) await recordAIFailure({
        operacion: 'ASSISTANT_CHAT', usuarioId: req.user.id, assistantConversationId: conversationId,
        organizationId: req.user.organizationId, operationId: `assistant-chat-failure:${req.correlationId || conversationId}`,
        modelo: getOpenAIAssistantModelName(),
        errorCode: error?.code || 'AI_ASSISTANT_FAILED',
        metadata: { correlation_id: req.correlationId },
      }).catch(() => undefined);
      const retryAttemptId = known ? nextAssistantRetry(error.code, turnId, attempt) : undefined;
      return res.status(status).json({
        success: false,
        code: known ? error.code : 'AI_ASSISTANT_FAILED',
        error: status >= 500 ? 'PRAVIA IA no pudo completar la consulta. Intenta de nuevo.' : error.message,
        ...(conversationId ? { conversationId } : {}),
        ...(retryAttemptId ? { retryAttemptId } : {}),
      });
    }
  }

  static async createConversation(req: Request, res: Response) {
    try {
      if (!req.user) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: 'Inicia sesión para continuar.' });
      const record = await assistantConversationService.create(req.user, { title: req.body?.title, context: req.body?.context });
      await logAudit(req.user.id, 'AI_CONVERSATION_CREATED', 'AssistantConversation', record.id, { correlation_id: req.correlationId });
      return res.status(201).json({ success: true, data: record });
    } catch (error: any) { return AIController.conversationError(res, error); }
  }

  static async listConversations(req: Request, res: Response) {
    try {
      if (!req.user) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: 'Inicia sesión para continuar.' });
      return res.json({ success: true, data: await assistantConversationService.list(req.user, req.query.status) });
    } catch (error: any) { return AIController.conversationError(res, error); }
  }

  static async getConversation(req: Request, res: Response) {
    try {
      if (!req.user) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: 'Inicia sesión para continuar.' });
      return res.json({ success: true, data: await assistantConversationService.get(req.user, req.params.conversationId) });
    } catch (error: any) { return AIController.conversationError(res, error); }
  }

  static async renameConversation(req: Request, res: Response) {
    try {
      if (!req.user) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: 'Inicia sesión para continuar.' });
      const record = await assistantConversationService.rename(req.user, req.params.conversationId, req.body?.title);
      await logAudit(req.user.id, 'AI_CONVERSATION_RENAMED', 'AssistantConversation', record.id, { correlation_id: req.correlationId });
      return res.json({ success: true, data: record });
    } catch (error: any) { return AIController.conversationError(res, error); }
  }

  static async archiveConversation(req: Request, res: Response) { return AIController.transitionConversation(req, res, 'archive'); }
  static async trashConversation(req: Request, res: Response) { return AIController.transitionConversation(req, res, 'trash'); }
  static async restoreConversation(req: Request, res: Response) { return AIController.transitionConversation(req, res, 'restore'); }

  private static async transitionConversation(req: Request, res: Response, action: 'archive' | 'trash' | 'restore') {
    try {
      if (!req.user) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: 'Inicia sesión para continuar.' });
      const record = await assistantConversationService.transition(req.user, req.params.conversationId, action);
      await logAudit(req.user.id, `AI_CONVERSATION_${action.toUpperCase()}`, 'AssistantConversation', record.id, { correlation_id: req.correlationId });
      return res.json({ success: true, data: record });
    } catch (error: any) { return AIController.conversationError(res, error); }
  }

  static async uploadConversationAttachment(req: Request, res: Response) {
    try {
      if (!req.user) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: 'Inicia sesión para continuar.' });
      if (!req.file) return res.status(400).json({ success: false, code: 'ASSISTANT_ATTACHMENT_REQUIRED', error: 'Selecciona un archivo.' });
      const record = await assistantConversationService.uploadAttachment(req.user, req.params.conversationId, req.file);
      await logAudit(req.user.id, 'AI_ATTACHMENT_UPLOADED', 'AssistantConversation', req.params.conversationId, {
        attachment_id: record.id, mime_type: record.mime_type, size_bytes: record.size_bytes, duplicate: record.duplicate,
      });
      return res.status(record.duplicate ? 200 : 201).json({ success: true, data: record });
    } catch (error: any) { return AIController.conversationError(res, error); }
  }

  static async linkConversationDocument(req: Request, res: Response) {
    try {
      if (!req.user) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: 'Inicia sesión para continuar.' });
      const record = await assistantConversationService.linkOfficialDocument(req.user, req.params.conversationId, String(req.body?.documentoId || ''));
      await logAudit(req.user.id, 'AI_DOCUMENT_LINKED', 'AssistantConversation', req.params.conversationId, { attachment_id: record.id, documento_id: record.documento_id });
      return res.status(201).json({ success: true, data: record });
    } catch (error: any) { return AIController.conversationError(res, error); }
  }

  static async conversationAttachmentUrl(req: Request, res: Response) {
    try {
      if (!req.user) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: 'Inicia sesión para continuar.' });
      return res.json({ success: true, data: await assistantConversationService.attachmentUrl(req.user, req.params.conversationId, req.params.attachmentId) });
    } catch (error: any) { return AIController.conversationError(res, error); }
  }

  static async archiveConversationAttachment(req: Request, res: Response) {
    try {
      if (!req.user) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: 'Inicia sesión para continuar.' });
      const record = await assistantConversationService.archiveAttachment(req.user, req.params.conversationId, req.params.attachmentId);
      await logAudit(req.user.id, 'AI_ATTACHMENT_ARCHIVED', 'AssistantConversation', req.params.conversationId, { attachment_id: record.id });
      return res.json({ success: true, data: record });
    } catch (error: any) { return AIController.conversationError(res, error); }
  }

  static async transcribeConversationAudio(req: Request, res: Response) {
    try {
      if (!req.user) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: 'Inicia sesión para continuar.' });
      const { attachment, buffer } = await assistantConversationService.attachmentBuffer(req.user, req.params.conversationId, req.params.attachmentId);
      if (!attachment.mime_type.startsWith('audio/')) return res.status(415).json({ success: false, code: 'ASSISTANT_AUDIO_REQUIRED', error: 'El adjunto seleccionado no es audio.' });
      if (attachment.transcription) return res.json({ success: true, data: { attachmentId: attachment.id, transcript: attachment.transcription }, idempotent: true });
      const requestKey = String(req.header('Idempotency-Key') || req.body?.idempotency_key || '').trim();
      if (!requestKey) return res.status(400).json({ success: false, code: 'AI_IDEMPOTENCY_CONTEXT_REQUIRED', error: 'La transcripción requiere una clave de idempotencia.' });
      const operationId = `assistant-transcription:${req.user.organizationId}:${attachment.id}:${requestKey}`;
      const result = await transcribeAssistantAudio({ buffer, mimeType: attachment.mime_type, filename: attachment.original_name,
        actor: { userId: req.user.id, organizationId: req.user.organizationId, membershipId: req.user.membershipId,
          role: req.user.rol, permissions: req.user.permissions, scope: req.user.scope, sessionId: req.user.sessionId },
        idempotencyKey: operationId, traceId: req.correlationId || operationId });
      const usage = await prisma.aiUsageEvent.findUnique({ where: {
        organization_id_idempotency_key: { organization_id: req.user.organizationId, idempotency_key: operationId },
      }, select: { model_code: true } });
      await prisma.assistantAttachment.update({ where: { id: attachment.id }, data: {
        transcription: result.text, transcription_model: usage?.model_code || null, transcribed_at: new Date(),
      } });
      await logAudit(req.user.id, 'AI_AUDIO_TRANSCRIBED', 'AssistantConversation', req.params.conversationId, {
        attachment_id: attachment.id, operation_code: 'ASSISTANT_TRANSCRIPTION',
        model: usage?.model_code || null, trace_id: req.correlationId || operationId,
      });
      return res.json({ success: true, data: { attachmentId: attachment.id, transcript: result.text } });
    } catch (error: any) {
      if (error instanceof AssistantTranscriptionError) return res.status(error.status).json({ success: false, code: error.code, error: error.message });
      return AIController.conversationError(res, error);
    }
  }

  private static conversationError(res: Response, error: any) {
    const status = error instanceof AssistantConversationError ? error.status : 500;
    return res.status(status).json({
      success: false,
      code: error instanceof AssistantConversationError ? error.code : 'ASSISTANT_CONVERSATION_FAILED',
      error: status >= 500 ? 'No fue posible completar la operación de la conversación.' : error.message,
    });
  }

  static async tools(req: Request, res: Response) {
    if (!req.user) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: 'Inicia sesión para continuar.' });
    return res.json({ success: true, tools: assistantToolCatalog(req.user), actions: assistantActionCatalog(req.user) });
  }

  static async confirmPreparedAction(req: Request, res: Response) {
    try {
      if (!req.user) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: 'Inicia sesión para continuar.' });
      const conversationId = String(req.body?.conversationId || '').trim();
      const confirmationId = String(req.body?.confirmationId || '').trim();
      if (!conversationId || !confirmationId) return res.status(400).json({ success: false, code: 'AI_CONFIRMATION_REFERENCE_REQUIRED', error: 'No se encontró la acción preparada.' });
      const reply = await confirmAssistantAction({ actor: req.user, conversationId, confirmationId, correlationId: req.correlationId || crypto.randomUUID() });
      const message = await assistantConversationService.addAssistantMessage(req.user, conversationId, { content: reply.message, sources: reply.sources, promptVersion: 'assistant-actions-v1' });
      return res.json({ ...reply, conversationId, messageId: message.id });
    } catch (error: any) {
      const status = error instanceof AssistantActionError ? error.status : 500;
      return res.status(status).json({ success: false, code: error?.code || 'AI_CONFIRMATION_FAILED', error: status >= 500 ? 'No pude completar la acción. No hice cambios adicionales.' : error.message });
    }
  }

  static async collectPreparedAction(req: Request, res: Response) {
    try {
      if (!req.user) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: 'Inicia sesión para continuar.' });
      const conversationId = String(req.body?.conversationId || '').trim();
      const actionKey = String(req.body?.actionKey || '').trim();
      if (!conversationId || !actionKey) return res.status(400).json({ success: false, code: 'AI_COLLECTION_REFERENCE_REQUIRED', error: 'No se encontró el formulario operativo.' });
      const userMessage = await assistantConversationService.addUserMessage(req.user, conversationId, {
        content: `Completé los datos solicitados para: ${actionKey}`,
        clientMessageId: String(req.body?.clientMessageId || crypto.randomUUID()),
        context: req.body?.context,
      });
      const reply = await prepareOrExecuteAssistantAction({
        actor: req.user,
        conversationId,
        messageId: userMessage.message.id,
        actionKey,
        args: req.body?.args || {},
        context: req.body?.context,
        correlationId: req.correlationId || crypto.randomUUID(),
        origin: 'USER_COMMAND',
      });
      const assistantMessage = await assistantConversationService.addAssistantMessage(req.user, conversationId, {
        content: reply.message,
        promptVersion: 'assistant-dynamic-form-v1',
        sources: reply.sources,
        inReplyToMessageId: userMessage.message.id,
      });
      return res.json({ ...reply, conversationId, messageId: assistantMessage.id });
    } catch (error: any) {
      const status = error instanceof AssistantActionError || error instanceof AssistantConversationError ? error.status : 500;
      return res.status(status).json({ success: false, code: error?.code || 'AI_COLLECTION_FAILED', error: status >= 500 ? 'No pude procesar el formulario operativo.' : error.message });
    }
  }

  static async cancelPreparedAction(req: Request, res: Response) {
    try {
      if (!req.user) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: 'Inicia sesión para continuar.' });
      const conversationId = String(req.body?.conversationId || '').trim();
      const confirmationId = String(req.body?.confirmationId || '').trim();
      if (!conversationId || !confirmationId) return res.status(400).json({ success: false, code: 'AI_CONFIRMATION_REFERENCE_REQUIRED', error: 'No se encontró la acción preparada.' });
      await cancelAssistantConfirmation(req.user, conversationId, confirmationId);
      return res.json({ status: 'success', message: 'Cancelé la acción pendiente; no hice cambios.', conversationId });
    } catch (error: any) {
      const status = error instanceof AssistantActionError ? error.status : 500;
      return res.status(status).json({ success: false, code: error?.code || 'AI_CONFIRMATION_CANCEL_FAILED', error: status >= 500 ? 'No fue posible cancelar la acción pendiente.' : error.message });
    }
  }

  static async executeTool(req: Request, res: Response) {
    try {
      if (!req.user) return res.status(401).json({ success: false, code: 'AUTH_REQUIRED', error: 'Inicia sesión para continuar.' });
      const result = await executeAssistantTool({ tool: req.params.tool as AssistantToolName, args: req.body?.args, context: req.body?.context, user: req.user, correlationId: req.correlationId || crypto.randomUUID() });
      return res.json(result);
    } catch (error: any) {
      const status = error instanceof AssistantToolError ? error.status : 500;
      return res.status(status).json({ success: false, code: error.code || 'AI_TOOL_FAILED', error: status === 500 ? 'No fue posible ejecutar la herramienta solicitada.' : error.message, correlation_id: req.correlationId });
    }
  }

  static async dashboard(req: Request, res: Response) {
    try {
      if (!req.user || !['DIRECCION', 'ADMINISTRACION'].includes(req.user.rol)) {
        return res.status(403).json({ success: false, code: 'AI_CONFIGURATION_ACCESS_DENIED', error: 'La configuración técnica de IA es exclusiva de roles administrativos.' });
      }
      const from = periodStart(req.query.periodo);
      const where = {
        created_at: { gte: from },
        ...(req.query.usuario_id && req.query.usuario_id !== 'TODOS' ? { usuario_id: String(req.query.usuario_id) } : {}),
        ...(req.query.operacion && req.query.operacion !== 'TODAS' ? { operacion: String(req.query.operacion) } : {}),
      };
      const [logs, users] = await Promise.all([
        prisma.aIUsageLog.findMany({
          where,
          include: {
            usuario: { select: { id: true, nombre: true, apellido: true } },
            expediente: { select: { id: true, numero_pravia: true, cliente_alias: true } },
          },
          orderBy: { created_at: 'desc' },
          take: 500,
        }),
        prisma.user.findMany({ where: { activo: true }, select: { id: true, nombre: true, apellido: true }, orderBy: { nombre: 'asc' } }),
      ]);

      const completed = logs.filter((item) => item.estatus === 'COMPLETADO');
      const totals = completed.reduce((acc, item) => {
        acc.requests += 1;
        acc.input += item.input_tokens;
        acc.output += item.output_tokens;
        acc.reasoning += item.reasoning_tokens;
        acc.tokens += item.total_tokens;
        acc.cost += asNumber(item.costo_estimado_usd);
        acc.documents += item.documentos_enviados;
        if (item.escalamiento_utilizado) acc.escalations += 1;
        return acc;
      }, { requests: 0, input: 0, output: 0, reasoning: 0, tokens: 0, cost: 0, documents: 0, escalations: 0 });

      const grouped = new Map<string, { modelo: string; solicitudes: number; tokens: number; costo_usd: number }>();
      for (const item of completed) {
        const current = grouped.get(item.modelo) || { modelo: item.modelo, solicitudes: 0, tokens: 0, costo_usd: 0 };
        current.solicitudes += 1;
        current.tokens += item.total_tokens;
        current.costo_usd += asNumber(item.costo_estimado_usd);
        grouped.set(item.modelo, current);
      }

      return res.json({
        success: true,
        configuracion: {
          provider: 'OPENAI',
          modelo_principal: getOpenAIModelName(),
          modelo_escalamiento: getOpenAIEscalationModelName(),
          api_key_configurada: Boolean((process.env.OPENAI_API_KEY || '').trim()),
          razonamiento: process.env.OPENAI_REASONING_EFFORT || 'high',
          escalamiento_habilitado: String(process.env.AI_ESCALATION_ENABLED || 'true').toLowerCase() !== 'false',
        },
        periodo: { desde: from },
        metricas: {
          solicitudes: totals.requests,
          fallidas: logs.length - completed.length,
          documentos: totals.documents,
          input_tokens: totals.input,
          output_tokens: totals.output,
          reasoning_tokens: totals.reasoning,
          total_tokens: totals.tokens,
          costo_estimado_usd: Number(totals.cost.toFixed(6)),
          escalaciones: totals.escalations,
        },
        por_modelo: [...grouped.values()].map((item) => ({ ...item, costo_usd: Number(item.costo_usd.toFixed(6)) })),
        operaciones: [...new Set(logs.map((item) => item.operacion))].sort(),
        usuarios: users,
        solicitudes_recientes: logs.slice(0, 100),
      });
    } catch (error: any) {
      return res.status(500).json({ success: false, error: 'No fue posible consultar el consumo de IA.', detail: error.message });
    }
  }
}

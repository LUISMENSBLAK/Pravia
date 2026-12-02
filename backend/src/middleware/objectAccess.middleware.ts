import type { NextFunction, Request, Response } from 'express';
import {
  canAccessAltaSession,
  canAccessAltaCarga,
  canAccessCompareciente,
  canAccessCotizacion,
  canAccessDocumento,
  canAccessProspecto,
  canAccessPredio,
  canModifyDocumento,
  canReadCotizacion,
  canReadProspecto,
} from '../services/objectAccess.service';

const deny = (res: Response, code: string, resource: string) =>
  res.status(403).json({ code, error: `No tienes acceso a ${resource}.` });

type AsyncMiddleware = (req: Request, res: Response, next: NextFunction) => Promise<unknown>;

const catchAsync = (handler: AsyncMiddleware) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    await handler(req, res, next);
  } catch (error) {
    next(error);
  }
};

export const requireProspectoObjectAccess = catchAsync(async (req, res, next) => {
  if (!req.user) return deny(res, 'AUTH_REQUIRED', 'este prospecto');
  const id = req.params.id || req.body?.prospecto_id;
  if (!id) return next();
  const allowed = ['GET', 'HEAD'].includes(req.method)
    ? await canReadProspecto(req.user, String(id))
    : await canAccessProspecto(req.user, String(id));
  if (allowed) return next();
  return deny(res, 'PROSPECTO_ACCESS_DENIED', 'este prospecto');
});

export const requireCotizacionObjectAccess = catchAsync(async (req, res, next) => {
  if (!req.user) return deny(res, 'AUTH_REQUIRED', 'esta cotización');
  const id = req.params.id || req.body?.cotizacion_id;
  if (!id) return next();
  const readOnlyPreview = req.method === 'POST' && /^\/[^/]+\/presupuesto\/vista-previa\/?$/.test(req.path);
  const allowed = ['GET', 'HEAD'].includes(req.method) || readOnlyPreview
    ? await canReadCotizacion(req.user, String(id))
    : await canAccessCotizacion(req.user, String(id));
  if (allowed) return next();
  return deny(res, 'COTIZACION_ACCESS_DENIED', 'esta cotización');
});

export const requireComparecienteObjectAccess = catchAsync(async (req, res, next) => {
  if (!req.user) return deny(res, 'AUTH_REQUIRED', 'este compareciente');
  const id = req.params.id || req.body?.compareciente_id;
  if (!id || await canAccessCompareciente(req.user, String(id))) return next();
  return deny(res, 'COMPARECIENTE_ACCESS_DENIED', 'este compareciente');
});

export const requireDocumentoObjectAccess = catchAsync(async (req, res, next) => {
  if (!req.user) return deny(res, 'AUTH_REQUIRED', 'este documento');
  const id = req.params.documentoId || req.params.id || req.body?.documento_id;
  if (!id) return next();
  // Nested write routes have already passed their parent object guard.
  const nested = Boolean(req.params.documentoId);
  const allowed = ['GET', 'HEAD'].includes(req.method) || nested
    ? await canAccessDocumento(req.user, String(id))
    : await canModifyDocumento(req.user, String(id));
  if (allowed) return next();
  return deny(res, 'DOCUMENTO_ACCESS_DENIED', 'este documento');
});

export const requirePredioObjectAccess = catchAsync(async (req, res, next) => {
  if (!req.user) return deny(res, 'AUTH_REQUIRED', 'este inmueble');
  const id = req.params.predioId || req.params.id || req.body?.predio_id;
  if (!id || await canAccessPredio(req.user, String(id), true)) return next();
  return deny(res, 'PREDIO_ACCESS_DENIED', 'este inmueble');
});

export const requireAltaSessionObjectAccess = catchAsync(async (req, res, next) => {
  if (!req.user) return deny(res, 'AUTH_REQUIRED', 'esta sesión de alta');
  const id = req.params.sessionId;
  if (!id || await canAccessAltaSession(req.user, String(id))) return next();
  return deny(res, 'ALTA_SESSION_ACCESS_DENIED', 'esta sesión de alta');
});

export const requireAltaCargaObjectAccess = catchAsync(async (req, res, next) => {
  if (!req.user) return deny(res, 'AUTH_REQUIRED', 'este documento temporal');
  const { sessionId, cargaId } = req.params;
  if (!sessionId || !cargaId || await canAccessAltaCarga(req.user, sessionId, cargaId)) return next();
  return deny(res, 'ALTA_DOCUMENT_ACCESS_DENIED', 'este documento temporal');
});

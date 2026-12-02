import express from 'express';
import { commercialPropertyHandler } from '../controllers/commercialProperty.controller';
import multer from 'multer';
import { DOCUMENT_UPLOAD_MAX_BYTES } from '../config/uploadLimits';
import {
  getCotizaciones, 
  getCotizacionById, 
  createCotizacion, 
  updateCotizacionEstado, 
  extractPresupuesto,
  generateCotizacionDocument,
  generateCotizacionDocumentPdf,
  updateCotizacionPresupuesto,
  previewCotizacionPresupuesto,
  registrarAnticipo,
  validarAnticipo,
  convertToExpediente,
  getCotizacionSeguimientos,
  createCotizacionSeguimiento,
  registerCotizacionDelivery,
  actCotizacionContract,
  getCotizacionDocumentos,
  unlinkCotizacionDocumento,
  viewCotizacionDocumento,
  downloadCotizacionDocumento,
  generateCotizacionAIProposal,
  decideCotizacionAIProposal,
  attachCotizacionAct,
  reviseCotizacionAct,
  draftCotizacionEmailWithAI,
  getExpedienteFolioSeries,
  createExpedienteFolioSeries,
  getExpedienteResponsiblesForCotizacion,
} from '../controllers/cotizaciones.controller';
import { requirePermission } from '../middleware/auth.middleware';
import { requireCotizacionObjectAccess, requireDocumentoObjectAccess } from '../middleware/objectAccess.middleware';

const router = express.Router();
router.get('/:id/inmueble', commercialPropertyHandler('cotizacion','read'));
router.get('/:id/inmueble/opciones', commercialPropertyHandler('cotizacion','options'));
router.put('/:id/inmueble', requirePermission('cotizaciones.write'), commercialPropertyHandler('cotizacion','select'));
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: DOCUMENT_UPLOAD_MAX_BYTES, files: 1 } });
router.param('id', requireCotizacionObjectAccess);

router.get('/', getCotizaciones);
router.get('/expediente-series', getExpedienteFolioSeries);
router.post('/expediente-series', createExpedienteFolioSeries);
router.get('/:id', getCotizacionById);
router.post('/', createCotizacion);
router.put('/:id/estado', updateCotizacionEstado);
router.post('/extraer-presupuesto', upload.single('archivo'), extractPresupuesto);
router.put('/:id/presupuesto', updateCotizacionPresupuesto);
router.post('/:id/presupuesto/vista-previa', previewCotizacionPresupuesto);
router.post('/:id/propuestas-ia', requirePermission('ai.use'), generateCotizacionAIProposal);
router.patch('/:id/propuestas-ia/:proposalId', decideCotizacionAIProposal);
router.post('/:id/correo-ia', requirePermission('cotizaciones.write'), requirePermission('ai.use'), draftCotizacionEmailWithAI);
router.post('/:id/generar-documento', generateCotizacionDocument);
router.post('/:id/documentos/:documentoId/generar-pdf', requireDocumentoObjectAccess, generateCotizacionDocumentPdf);
router.post('/:id/anticipo', requirePermission('finanzas.write'), registrarAnticipo);
router.post('/pago/:pagoId/validar', requirePermission('finanzas.validate'), validarAnticipo);
router.post('/:id/convertir', requirePermission('expedientes.write'), convertToExpediente);
router.get('/:id/responsables-expediente', requirePermission('expedientes.write'), getExpedienteResponsiblesForCotizacion);
router.get('/:id/seguimientos', getCotizacionSeguimientos);
router.post('/:id/seguimientos', createCotizacionSeguimiento);
router.post('/:id/registrar-envio', registerCotizacionDelivery);
router.post('/:id/acciones', actCotizacionContract);
router.post('/:id/actos', requirePermission('cotizaciones.write'), attachCotizacionAct);
router.patch('/:id/actos/:relationId', requirePermission('cotizaciones.write'), reviseCotizacionAct);
// Documentos de Cotización (Heredados de Prospecto + Subidos en Cotización)
router.get('/:id/documentos', getCotizacionDocumentos);
router.get('/:id/documentos/:documentoId/ver', requireDocumentoObjectAccess, requirePermission('documentos.read'), viewCotizacionDocumento);
router.get('/:id/documentos/:documentoId/descargar', requireDocumentoObjectAccess, requirePermission('documentos.read'), downloadCotizacionDocumento);
router.delete('/:id/documentos/:documentoId', requireDocumentoObjectAccess, requirePermission('documentos.unlink'), unlinkCotizacionDocumento);

export default router;

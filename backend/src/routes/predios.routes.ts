import express from 'express';
import {
  advancePredioPdfIndex, applyPredioProposal, createPredio, getPredio, getPredioDocumentoUrl, getPredioPdfIndex, listPredios, proposePredioFromDocument,
  importPredioExpedienteDocument, listPredioDrafts, listPredioExpedienteDocuments, startPredioDraft, unlinkPredioDocumento, updatePredio, updatePredioDocumento, uploadPredioDocumento, uploadPredioDocumentoMulter,
} from '../controllers/predios.controller';
import { requirePermission } from '../middleware/auth.middleware';
import { requirePredioObjectAccess } from '../middleware/objectAccess.middleware';

const router = express.Router();
router.get('/', listPredios);
router.post('/', requirePermission('expedientes.write'), createPredio);
router.get('/borradores', requirePermission('expedientes.write'), listPredioDrafts);
router.post('/borradores', requirePermission('expedientes.write'), startPredioDraft);
router.get('/:id', requirePredioObjectAccess, getPredio);
router.patch('/:id', requirePermission('expedientes.write'), requirePredioObjectAccess, updatePredio);
router.post('/:id/documentos', requirePermission('documentos.write'), requirePredioObjectAccess, uploadPredioDocumentoMulter.single('file'), uploadPredioDocumento);
router.get('/:id/documentos/:documentoId/url', requirePermission('documentos.read'), requirePredioObjectAccess, getPredioDocumentoUrl);
router.patch('/:id/documentos/vinculos/:linkId', requirePermission('documentos.write'), requirePredioObjectAccess, updatePredioDocumento);
router.post('/:id/documentos/:documentoId/desvincular', requirePermission('documentos.unlink'), requirePredioObjectAccess, unlinkPredioDocumento);
router.get('/:id/documentos/:documentoId/indice', requirePermission('documentos.read'), requirePredioObjectAccess, getPredioPdfIndex);
router.post('/:id/documentos/:documentoId/indice', requirePermission('documentos.read'), requirePermission('ia.execute'), requirePredioObjectAccess, advancePredioPdfIndex);
router.get('/:id/expedientes/:expedienteId/documentos', requirePermission('documentos.read'), requirePredioObjectAccess, listPredioExpedienteDocuments);
router.post('/:id/expedientes/:expedienteId/documentos/importar', requirePermission('documentos.write'), requirePredioObjectAccess, importPredioExpedienteDocument);
router.post('/:id/extracciones/preview', requirePermission('documentos.read'), requirePermission('ia.execute'), requirePredioObjectAccess, proposePredioFromDocument);
router.post('/:id/extracciones/:extraccionId/aplicar', requirePermission('expedientes.write'), requirePermission('ia.execute'), requirePredioObjectAccess, applyPredioProposal);
export default router;

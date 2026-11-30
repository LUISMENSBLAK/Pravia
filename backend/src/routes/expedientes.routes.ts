import express from 'express';
import { getManualArtifactOptions, selectManualArtifacts } from '../controllers/expedienteArtifacts.controller';
import { readCaseSheets, generateCaseSheet, caseSheetUrl } from '../controllers/caseSheet.controller';
import {
  getExpedientes,
  getEligibleCotizacionesForExpediente,
  getExpedienteById,
  createExpediente,
  convertCotizacionToExpediente,
  transitionEstatus,
  addMovimientoFinanciero,
  reverseMovimientoFinanciero,
  updateMovimientoAdjunto,
  uploadMulter,
  uploadDocumentoMulter,
  uploadMovimientoAdjuntoFile,
  streamMovimientoAdjunto,
  downloadMovimientoAdjunto,
  archiveExpediente,
  updateExpedienteHeader,
  addExpedienteDocumento,
  deleteExpedienteDocumento,
  updateExpedienteDocumento,
  updateExpedienteRequisito,
  streamExpedienteDocumento,
  downloadExpedienteDocumento,
  getTiposActo,
  registerFinalDelivery,
  createPostfirmaTask,
  updatePostfirmaTask,
  transitionPostfirma,
} from '../controllers/expedientes.controller';

import {
  getProyectoEscritura,
  uploadProyectoMulter,
  uploadProyectoVersion,
  updateProyectoVersion,
  streamProyectoVersion,
  downloadProyectoVersion,
  analizarProyectoConIA,
  streamIAReport,
  downloadIAReport,
  downloadCarpetaZip,
  getDatosDetectadosMatrix,
  saveProyectoAsNotaryTemplate,
  getProyectoWorkspace,
  generarProyectoContractual,
  generarProyectoDesdeMachoteExcepcional,
  generarBorradorProyecto,
  generarBorradorDesdeMachote,
  aplicarIndicacionesProyecto,
} from '../controllers/proyectos.controller';
import { requireAnyPermission, requireExpedienteAccess, requirePermission } from '../middleware/auth.middleware';
import { applyExpedienteActoChange, listExpedienteActos, previewExpedienteActoChange, updateExpedienteActoObjectPercentage } from '../controllers/expedienteActos.controller';
import {
  applyExpedientePartyChange,
  createExpedientePartyRole,
  getExpedientePartyCatalogs,
  listExpedienteParties,
  previewExpedientePartyChange,
  searchExpedienteParties,
  validateExpedientePartyData,
} from '../controllers/expedienteParties.controller';
import {
  applyExpedientePredioChange,
  getExpedientePredioCatalogs,
  listExpedientePredios,
  previewExpedientePredioChange,
  searchExpedientePredios,
} from '../controllers/expedientePredios.controller';
import {
  createExpedienteSeguimientoExtraordinary,
  getExpedienteSeguimiento,
  materializeExpedienteSeguimiento,
  reopenExpedienteSeguimientoActividad,
  setExpedienteSeguimientoDependencies,
  updateExpedienteSeguimientoActividad,
} from '../controllers/expedienteSeguimiento.controller';
import {
  archiveExpedienteDocumentFolder,
  createExpedienteDocumentFolder,
  downloadExpedienteAppendixFile,
  downloadExpedienteAppendixZip,
  getExpedienteAppendixSignedUrl,
  getExpedienteDocumentAppendix,
  getExpedienteDocumentFolderDestinations,
  importExpedienteDocumentBatch,
  importExpedienteDocuments,
  linkExpedienteDocumentFolder,
  moveExpedienteDocumentItems,
  renameExpedienteDocumentFolder,
  removeExpedienteHistoricalDocument,
  syncExpedienteDocumentAppendix,
  syncExpedienteLinkedDocumentFolders,
  uploadDocumentBatchMulter,
} from '../controllers/expedienteDocuments.controller';
import {
  generateExpedienteArtifact,
  getExpedienteArtifactUrl,
  getExpedienteArtifacts,
  getExpedienteInstitutions,
  selectExpedienteInstitutions,
  materializeExpedienteArtifacts,
  previewExpedienteArtifactGeneration,
  uploadExp006Multer,
  uploadExpedienteArtifact,
  validateExpedienteArtifact,
} from '../controllers/expedienteArtifacts.controller';
import {
  deleteExpedienteBudgetPdf,
  generateExpedienteBudgetPdf,
  getExpedienteBudget,
  getExpedienteBudgetPdfUrl,
  previewExpedienteBudget,
  updateExpedienteBudget,
} from '../controllers/expedienteBudget.controller';
import {
  applyExpedienteIncome, completeExpedienteIncomeInvoice, createExternalPaymentRequest, createInternalPaymentRequest,
  generateExpedientePraviaReceipt, generateExpedienteAccountStatement, getExpedienteFinance, getExpedienteFinanceDocumentUrl,
  payExpedienteRequest, previewExpedienteIncomeAI, proposeExpedienteFinanceAI, reportExpedienteIncome,
  retireExpedienteFinanceDocument, uploadExp008, validateExpedienteFinanceAI,
  verifyExpedientePraviaReceipt, voidExpedienteIncome, voidExpedientePaymentRequest,
} from '../controllers/expedienteFinance.controller';
import { addExpedienteActivityNote, listExpedienteActivity } from '../controllers/expedienteActivity.controller';
import { ensureExpedienteQuestionnaires, listExpedienteQuestionnaireAnswers, listExpedienteQuestionnaires, saveExpedienteQuestionnaireAnswers } from '../controllers/expedienteQuestionnaires.controller';
import { assignArchivo, downloadArchivoAppendix, generateArchivoNote, getExpedienteArchivo, uploadArchivoAppendix } from '../controllers/archivo.controller';

const router = express.Router();
router.param('id', requireExpedienteAccess);

router.get('/tipos-acto', getTiposActo);
router.get('/cotizaciones-elegibles', requirePermission('expedientes.write'), getEligibleCotizacionesForExpediente);
router.get('/comprobantes-pravia/verificar/:token', requirePermission('expedientes.read'), verifyExpedientePraviaReceipt);
router.get('/', getExpedientes);
router.get('/:id', getExpedienteById);
router.get('/:id/archivo', requirePermission('expedientes.read'), getExpedienteArchivo);
router.post('/:id/archivo/apendice', requirePermission('documentos.write'), uploadDocumentoMulter.single('file'), uploadArchivoAppendix);
router.get('/:id/archivo/apendice/:itemId/descargar', requirePermission('documentos.read'), downloadArchivoAppendix);
router.post('/:id/archivo/formatos/generar', requirePermission('documentos.write'), generateArchivoNote);
router.post('/:id/archivo', requirePermission('expedientes.write'), assignArchivo);
router.get('/:id/actividad', requirePermission('expedientes.read'), listExpedienteActivity);
router.post('/:id/actividad/notas', requirePermission('expedientes.write'), addExpedienteActivityNote);
router.get('/:id/cuestionarios', requirePermission('expedientes.read'), requirePermission('compliance.read'), requirePermission('compliance.sensitive.read'), listExpedienteQuestionnaires);
router.post('/:id/cuestionarios/asegurar', requirePermission('expedientes.write'), requirePermission('compliance.write'), requirePermission('compliance.sensitive.read'), ensureExpedienteQuestionnaires);
router.get('/:id/cuestionarios/respuestas', requirePermission('expedientes.read'), listExpedienteQuestionnaireAnswers);
router.post('/:id/cuestionarios/respuestas', requirePermission('expedientes.write'), requirePermission('compliance.write'), requirePermission('compliance.sensitive.read'), saveExpedienteQuestionnaireAnswers);
router.get('/:id/actos', listExpedienteActos);
router.post('/:id/actos/preview', requirePermission('expedientes.write'), previewExpedienteActoChange);
router.post('/:id/actos/aplicar', requirePermission('expedientes.write'), applyExpedienteActoChange);
router.patch('/:id/actos/:actId/porcentaje-objeto', requirePermission('expedientes.write'), updateExpedienteActoObjectPercentage);
router.get('/:id/comparecientes', requirePermission('comparecientes.read'), listExpedienteParties);
router.get('/:id/comparecientes/buscar', requirePermission('comparecientes.read'), searchExpedienteParties);
router.get('/:id/comparecientes/catalogos', requirePermission('comparecientes.read'), getExpedientePartyCatalogs);
router.post('/:id/comparecientes/roles', requirePermission('expedientes.write'), requirePermission('comparecientes.write'), createExpedientePartyRole);
router.post('/:id/comparecientes/preview', requirePermission('expedientes.write'), requirePermission('comparecientes.write'), previewExpedientePartyChange);
router.post('/:id/comparecientes/aplicar', requirePermission('expedientes.write'), requirePermission('comparecientes.write'), applyExpedientePartyChange);
router.post('/:id/comparecientes/:relationId/validar-datos', requirePermission('expedientes.write'), requirePermission('comparecientes.write'), validateExpedientePartyData);
router.get('/:id/predios', listExpedientePredios);
router.get('/:id/predios/buscar', searchExpedientePredios);
router.get('/:id/predios/catalogos', getExpedientePredioCatalogs);
router.post('/:id/predios/preview', requirePermission('expedientes.write'), previewExpedientePredioChange);
router.post('/:id/predios/aplicar', requirePermission('expedientes.write'), applyExpedientePredioChange);
router.get('/:id/seguimiento', requirePermission('expedientes.read'), getExpedienteSeguimiento);
router.post('/:id/seguimiento/materializar', requirePermission('expedientes.write'), materializeExpedienteSeguimiento);
router.post('/:id/seguimiento/actividades-extraordinarias', requirePermission('expedientes.write'), createExpedienteSeguimientoExtraordinary);
router.patch('/:id/seguimiento/actividades/:activityId', requirePermission('expedientes.write'), updateExpedienteSeguimientoActividad);
router.put('/:id/seguimiento/actividades/:activityId/dependencias', requirePermission('expedientes.write'), setExpedienteSeguimientoDependencies);
router.post('/:id/seguimiento/actividades/:activityId/reabrir', requirePermission('expedientes.write'), reopenExpedienteSeguimientoActividad);
router.get('/:id/plantillas-formatos', requirePermission('documentos.read'), getExpedienteArtifacts);
router.get('/:id/plantillas-formatos/seleccion', requirePermission('documentos.read'), getManualArtifactOptions);
router.put('/:id/plantillas-formatos/seleccion', requirePermission('documentos.write'), selectManualArtifacts);
router.post('/:id/plantillas-formatos/materializar', requirePermission('documentos.write'), materializeExpedienteArtifacts);
router.get('/:id/plantillas-formatos/instituciones', requirePermission('documentos.read'), getExpedienteInstitutions);
router.put('/:id/plantillas-formatos/instituciones', requirePermission('expedientes.write'), requirePermission('documentos.write'), selectExpedienteInstitutions);
router.post('/:id/plantillas-formatos/:pendingId/generar/preview', requirePermission('ia.execute'), previewExpedienteArtifactGeneration);
router.post('/:id/plantillas-formatos/:pendingId/generar', requirePermission('ia.execute'), generateExpedienteArtifact);
router.post('/:id/plantillas-formatos/:pendingId/upload', requirePermission('documentos.write'), uploadExp006Multer.single('file'), uploadExpedienteArtifact);
router.post('/:id/plantillas-formatos/:pendingId/validar', requirePermission('documentos.write'), validateExpedienteArtifact);
router.get('/:id/plantillas-formatos/:pendingId/url', requirePermission('documentos.read'), getExpedienteArtifactUrl);
router.get('/:id/presupuesto', requirePermission('expedientes.read'), getExpedienteBudget);
router.post('/:id/presupuesto/vista-previa', requirePermission('expedientes.read'), previewExpedienteBudget);
router.put('/:id/presupuesto', requirePermission('expedientes.write'), updateExpedienteBudget);
router.post('/:id/presupuesto/generar', requirePermission('expedientes.write'), requirePermission('documentos.write'), generateExpedienteBudgetPdf);
router.get('/:id/presupuesto/documentos/:historyId/url', requirePermission('documentos.read'), getExpedienteBudgetPdfUrl);
router.delete('/:id/presupuesto/documentos/:historyId', requirePermission('documentos.unlink'), deleteExpedienteBudgetPdf);
router.get('/:id/finanzas-operativas', requirePermission('expedientes.read'), getExpedienteFinance);
router.post('/:id/finanzas-operativas/estado-cuenta', requirePermission('expedientes.read'), requirePermission('documentos.write'), generateExpedienteAccountStatement);
router.post('/:id/finanzas-operativas/ingresos', requireAnyPermission('expedientes.write', 'finanzas.write'), requirePermission('documentos.write'), uploadExp008.fields([{ name: 'file', maxCount: 1 }, { name: 'invoice_pdf', maxCount: 1 }, { name: 'invoice_xml', maxCount: 1 }]), reportExpedienteIncome);
router.post('/:id/finanzas-operativas/ingresos/ia/vista-previa', requireAnyPermission('expedientes.write', 'finanzas.write'), requirePermission('documentos.write'), requirePermission('ia.execute'), uploadExp008.single('file'), previewExpedienteIncomeAI);
router.post('/:id/finanzas-operativas/solicitudes/interna', requireAnyPermission('expedientes.write', 'finanzas.write'), requirePermission('documentos.write'), createInternalPaymentRequest);
router.post('/:id/finanzas-operativas/solicitudes/externa', requireAnyPermission('expedientes.write', 'finanzas.write'), requirePermission('documentos.write'), uploadExp008.single('file'), createExternalPaymentRequest);
router.post('/:id/finanzas-operativas/ia/proponer', requirePermission('ia.execute'), proposeExpedienteFinanceAI);
router.post('/:id/finanzas-operativas/ia/propuestas/:proposalId/validar', requirePermission('finanzas.validate'), validateExpedienteFinanceAI);
router.post('/:id/finanzas-operativas/ingresos/:incomeId/aplicar', requirePermission('finanzas.validate'), applyExpedienteIncome);
router.post('/:id/finanzas-operativas/ingresos/:incomeId/factura', requirePermission('finanzas.validate'), requirePermission('documentos.write'), uploadExp008.fields([{ name: 'invoice_pdf', maxCount: 1 }, { name: 'invoice_xml', maxCount: 1 }]), completeExpedienteIncomeInvoice);
router.post('/:id/finanzas-operativas/solicitudes/:requestId/pagar', requirePermission('finanzas.validate'), uploadExp008.fields([{ name: 'payment_proof', maxCount: 1 }, { name: 'fiscal_document', maxCount: 1 }, { name: 'fiscal_document_pdf', maxCount: 1 }, { name: 'fiscal_document_xml', maxCount: 1 }]), payExpedienteRequest);
router.post('/:id/finanzas-operativas/movimientos/:movementId/comprobante-pravia', requirePermission('finanzas.validate'), requirePermission('documentos.write'), generateExpedientePraviaReceipt);
router.get('/:id/finanzas-operativas/documentos/:linkId/url', requirePermission('documentos.read'), getExpedienteFinanceDocumentUrl);
router.delete('/:id/finanzas-operativas/documentos/:linkId', requirePermission('documentos.unlink'), retireExpedienteFinanceDocument);
router.post('/:id/finanzas-operativas/ingresos/:incomeId/anular', requirePermission('finanzas.validate'), voidExpedienteIncome);
router.post('/:id/finanzas-operativas/solicitudes/:requestId/anular', requirePermission('finanzas.validate'), voidExpedientePaymentRequest);
router.post('/', createExpediente);
router.patch('/:id', requirePermission('expedientes.write'), updateExpedienteHeader);
router.post('/convertir-cotizacion', convertCotizacionToExpediente);
router.post('/:id/transicion-estatus', requirePermission('expedientes.write'), transitionEstatus);
router.post('/:id/entrega', registerFinalDelivery);
router.post('/:id/postfirma/tramites', createPostfirmaTask);
router.patch('/:id/postfirma/tramites/:taskId', updatePostfirmaTask);
router.post('/:id/postfirma/transicion', transitionPostfirma);

// Financial movements
router.post('/:id/movimientos', requirePermission('finanzas.write'), addMovimientoFinanciero);
router.post('/:id/movimientos/:movimientoId/revertir', requirePermission('finanzas.write'), reverseMovimientoFinanciero);
router.patch('/:id/movimientos/:movimientoId/adjunto', requirePermission('finanzas.write'), updateMovimientoAdjunto);
router.post('/:id/movimientos/:movimientoId/adjuntos/upload', requirePermission('finanzas.write'), uploadMulter.single('file'), uploadMovimientoAdjuntoFile);
router.get('/:id/movimientos/:movimientoId/adjuntos/:tipo/visualizar', requirePermission('finanzas.read'), streamMovimientoAdjunto);
router.get('/:id/movimientos/:movimientoId/adjuntos/:tipo/descargar', requirePermission('finanzas.read'), downloadMovimientoAdjunto);

// Archivo Documental & Folder ZIP Downloads
router.post('/:id/archivar', requirePermission('expedientes.archive'), archiveExpediente);
router.get('/:id/documentos/descargar-zip', downloadCarpetaZip);
router.get('/:id/carpetas/:carpeta/zip', downloadCarpetaZip);
router.get('/:id/documentos/apendice', requirePermission('documentos.read'), getExpedienteDocumentAppendix);
router.post('/:id/documentos/carga-lote', requirePermission('documentos.write'), uploadDocumentBatchMulter.fields([{ name: 'archive', maxCount: 1 }, { name: 'files', maxCount: 300 }]), importExpedienteDocumentBatch);
router.post('/:id/documentos/sincronizar', requirePermission('documentos.write'), syncExpedienteDocumentAppendix);
router.post('/:id/documentos/importar/:origin(compareciente|predio)', requirePermission('documentos.write'), importExpedienteDocuments);
router.post('/:id/documentos/carpetas', requirePermission('documentos.write'), createExpedienteDocumentFolder);
router.get('/:id/documentos/carpetas/destinos', requirePermission('documentos.read'), getExpedienteDocumentFolderDestinations);
router.patch('/:id/documentos/carpetas/:folderId/destino', requirePermission('documentos.write'), linkExpedienteDocumentFolder);
router.post('/:id/documentos/carpetas/sincronizar-destinos', requirePermission('documentos.write'), syncExpedienteLinkedDocumentFolders);
router.patch('/:id/documentos/carpetas/:folderId', requirePermission('documentos.write'), renameExpedienteDocumentFolder);
router.delete('/:id/documentos/carpetas/:folderId', requirePermission('documentos.unlink'), archiveExpedienteDocumentFolder);
router.post('/:id/documentos/mover', requirePermission('documentos.write'), moveExpedienteDocumentItems);
router.get('/:id/documentos/apendice/:itemId/descargar', requirePermission('documentos.read'), downloadExpedienteAppendixFile);
router.delete('/:id/documentos/apendice/historial/:itemId', requirePermission('documentos.unlink'), removeExpedienteHistoricalDocument);
router.post('/:id/documentos/apendice/descargar-zip', requirePermission('documentos.read'), downloadExpedienteAppendixZip);
router.get('/:id/documentos/apendice/:itemId/url', requirePermission('documentos.read'), getExpedienteAppendixSignedUrl);
router.post('/:id/documentos', requirePermission('documentos.write'), uploadDocumentoMulter.single('file'), addExpedienteDocumento);
router.patch('/:id/requisitos/:requisitoId', updateExpedienteRequisito);
router.patch('/:id/documentos/:documentoId', requirePermission('documentos.write'), updateExpedienteDocumento);
router.delete('/:id/documentos/:documentoId', requirePermission('documentos.unlink'), deleteExpedienteDocumento);
router.get('/:id/documentos/:documentoId/visualizar', requirePermission('documentos.read'), streamExpedienteDocumento);
router.get('/:id/documentos/:documentoId/descargar', requirePermission('documentos.read'), downloadExpedienteDocumento);

// Proyecto de Escritura & IA Analysis Reports
router.get('/:id/proyecto', requirePermission('expedientes.project.read'), getProyectoEscritura);
router.get('/:id/proyecto/workspace', requirePermission('expedientes.project.read'), getProyectoWorkspace);
router.get('/:id/proyecto/matriz-datos', requirePermission('expedientes.project.read'), getDatosDetectadosMatrix);
router.post('/:id/proyecto/borrador', requirePermission('expedientes.write'), requirePermission('documentos.write'), generarBorradorProyecto);
router.post('/:id/proyecto/borrador-desde-machote', requirePermission('expedientes.write'), requirePermission('documentos.write'), uploadProyectoMulter.single('file'), generarBorradorDesdeMachote);
router.post('/:id/proyecto/generar', requirePermission('expedientes.write'), requirePermission('documentos.write'), requirePermission('ia.execute'), generarProyectoContractual);
router.post('/:id/proyecto/generar-desde-machote', requirePermission('expedientes.write'), requirePermission('documentos.write'), requirePermission('ia.execute'), uploadProyectoMulter.single('file'), generarProyectoDesdeMachoteExcepcional);
router.post('/:id/proyecto/aplicar-indicaciones', requirePermission('expedientes.write'), requirePermission('documentos.write'), requirePermission('ia.execute'), aplicarIndicacionesProyecto);
router.post('/:id/proyecto/upload', requirePermission('expedientes.write'), requirePermission('documentos.write'), uploadProyectoMulter.single('file'), uploadProyectoVersion);
router.patch('/:id/proyecto/versions/:versionId', requirePermission('expedientes.write'), requirePermission('documentos.write'), updateProyectoVersion);
router.get('/:id/proyecto/versions/:versionId/visualizar', requirePermission('expedientes.project.read'), streamProyectoVersion);
router.get('/:id/proyecto/versions/:versionId/descargar', requirePermission('expedientes.project.read'), downloadProyectoVersion);
router.post('/:id/proyecto/versions/:versionId/guardar-como-plantilla', requirePermission('expedientes.project.read'), requirePermission('configuracion.plantillas_formatos.manage'), saveProyectoAsNotaryTemplate);
router.post('/:id/proyecto/analizar-ia', requirePermission('documentos.write'), requirePermission('ia.execute'), analizarProyectoConIA);
router.get('/:id/proyecto/reporte-ia/visualizar', requirePermission('expedientes.project.read'), streamIAReport);
router.get('/:id/proyecto/reporte-ia/descargar', requirePermission('expedientes.project.read'), downloadIAReport);

router.get('/:id/ficha', requirePermission('expedientes.read'), requirePermission('documentos.read'), readCaseSheets);
router.post('/:id/ficha', requirePermission('expedientes.write'), requirePermission('documentos.write'), generateCaseSheet);
router.get('/:id/ficha/:documentId/url', requirePermission('expedientes.read'), requirePermission('documentos.read'), caseSheetUrl);
export default router;

// Run via `docker exec -i <QA container> node < linux-runtime-probes.cjs`.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { Document, Packer, Paragraph } = require('docx');
const { createCanvas } = require('@napi-rs/canvas');
const { PrismaClient } = require('@prisma/client');
const { PDFParse } = require('pdf-parse');
const { convertDocxToPdf } = require('./dist/services/docxPdfConverter.service');
const { FiscalDocumentExtractionService } = require('./dist/services/fiscalDocumentExtraction.service');
const { generatePldFepPoder, validatePldFepXml } = require('./dist/domain/pldFepPoder');
const { generateDeclaranotCesacion, validateDeclaranotCesacion } = require('./dist/domain/declaranotCesacion');
const { uploadFile, downloadFile, deleteFile } = require('./dist/storage/storage.service');
const { runWithActorContext } = require('./dist/auth/actorContext');

(async () => {
  assert.equal(process.platform, 'linux');
  assert.notEqual(process.getuid(), 0, 'Run the actual image user, not root.');
  assert.equal(process.env.NODE_ENV, 'production');
  assert.equal(process.env.AI_EXTERNAL_ENABLED, 'false');
  const health = await fetch('http://127.0.0.1:3001/health', { signal: AbortSignal.timeout(5_000) }).then(async response => {
    assert.equal(response.status, 200);
    return response.json();
  });
  for (const key of ['api', 'database', 'storage']) assert.equal(health[key], 'ok', key);
  assert.equal(health.database_mode, 'local');
  assert.equal(health.storage_mode, 'local');
  console.log(`PASS Linux ${process.arch}: arranque, PostgreSQL y Storage aislados`);

  const txt = generateDeclaranotCesacion({ ejercicio: '2026', fecha_operacion: '2026-11-30', fecha_escritura: '29/10/2026', numero_escritura: 'QA01', rfc_persona_moral: 'QAS201015QA1', razon_social: 'SOCIEDAD SINTÉTICA' });
  validateDeclaranotCesacion(txt.bytes);
  const xml = await generatePldFepPoder({
    mes_reportado: '202611', clave_sujeto_obligado: 'QAXA851212QL1', referencia_aviso: 'QA001', prioridad: 1, tipo_alerta: 521,
    instrumento_publico: '123456', fecha_operacion: '2026-11-15',
    solicitantes: [{ nombre: 'QA', apellido_paterno: 'PRIMERO', apellido_materno: 'SEGUNDO', fecha_nacimiento: '19850101' }],
    poderdantes: [{ tipo_persona: 'MORAL', denominacion_razon: 'SOCIEDAD QA', fecha_constitucion: '2010-03-05', pais_nacionalidad: 'MX', giro_mercantil: '5313110' }],
    apoderados: [{ tipo_poder: '2', tipo_persona: 'FISICA', nombre: 'PERSONA', apellido_paterno: 'PRIMERA', apellido_materno: 'SEGUNDA', fecha_nacimiento: '19910512', pais_nacionalidad: 'MX' }],
  }, { tipo_alerta: ['521', '9999'], clave_otra_alerta: '9999', pais_nacionalidad: ['MX'], tipo_poder: ['2'], giro_mercantil: ['5313110'] }, new Date('2026-11-30T18:00:00Z'));
  await validatePldFepXml(xml.bytes);
  const db = new PrismaClient({ datasourceUrl: process.env.LOCAL_DATABASE_URL });
  try {
    const org = await db.organization.create({ data: { name: 'Organización sintética · smoke Linux' } });
    const user = await db.user.create({ data: { email: 'smoke-linux@pravia.test', nombre: 'QA', apellido: 'Linux',
      password_hash: 'LOCAL_QA_NO_LOGIN', rol: 'DIRECCION', activo: false } });
    const membership = await db.organizationMembership.create({ data: { organization_id: org.id, user_id: user.id, rol: 'DIRECCION' } });
    await db.tenantEntitlement.create({ data: { organization_id: org.id, included_storage_bytes: 1048576n, total_storage_capacity_bytes: 1048576n } });
    await db.tenantStorageUsage.create({ data: { organization_id: org.id } });
    const key = `organizations/${org.id}/qa-linux/${crypto.randomUUID()}.xml`;
    await runWithActorContext({ userId: user.id, organizationId: org.id, membershipId: membership.id,
      sessionId: crypto.randomUUID(), role: 'DIRECCION', permissions: ['documentos.read', 'documentos.write'], scope: 'GLOBAL' }, async () => {
      try {
        await uploadFile(xml.bytes, key, xml.mimeType);
        assert.deepEqual(await downloadFile(key), xml.bytes);
      } finally { await deleteFile(key); }
    });
  } finally { await db.$disconnect(); }
  console.log('PASS TXT, XSD FEP y lectura posterior por Storage');

  const word = await Packer.toBuffer(new Document({ sections: [{ children: [new Paragraph('PRAVIA DOCUMENTO SINTETICO SIN VALIDEZ')] }] }));
  const pdf = await convertDocxToPdf(word);
  const parser = new PDFParse({ data: pdf });
  try { assert.match((await parser.getText()).text, /PRAVIA DOCUMENTO SINTETICO SIN VALIDEZ/); }
  finally { await parser.destroy(); }
  console.log('PASS conversión de DOCX con LibreOffice y lectura independiente de PDF');

  const canvas = createCanvas(1500, 600);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, 1500, 600);
  ctx.font = 'bold 42px sans-serif'; ctx.fillStyle = '#171717';
  ['CONSTANCIA DE SITUACION FISCAL', 'RFC: QAFA010101QA1', 'Codigo Postal: 63735', 'Regimen Fiscal: 605 Sueldos y Salarios'].forEach((text, index) => ctx.fillText(text, 40, 85 + index * 100));
  const png = canvas.toBuffer('image/png');
  const ocr = await new FiscalDocumentExtractionService().extract({ buffer: png, originalname: 'CSF_SINTETICA.png', mimetype: 'image/png', size: png.length });
  assert.equal(ocr.source, 'LOCAL_OCR_IMAGE');
  assert.equal(ocr.codigo_postal, '63735');
  console.log('PASS OCR local en español con una imagen sintética');
})().catch(error => { console.error(error.code || error.name, error.message); process.exitCode = 1; });

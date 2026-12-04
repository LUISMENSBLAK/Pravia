/** Opt-in original-document diagnostics. Never uses the production database,
 * seeds production pricing, prints personal fields, or bypasses AiGateway. */
import 'dotenv/config';
import { readFile, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma, PrismaClient } from '@prisma/client';
import { AiGateway, type AiProviderAdapter } from '../src/platform/aiGateway.service';
import { OpenAiResponsesGatewayAdapter } from '../src/platform/openaiResponsesGateway.adapter';
import { extraerMultiplesDocumentos, extraerPredioDesdeDocumento, type DocumentoParaExtraccion } from '../src/services/openaiDocument.service';
import { partyDocumentSources, consolidatePartyDocuments, resolvePartyAddresses, documentedPartyName } from '../src/domain/partyDocumentPolicy';
import { cotejarIneCurp } from '../src/domain/ineCurpCotejo';
import { consolidateExtractedFields } from '../src/domain/documentExtraction';
import { propertyTargetFrom } from '../src/domain/propertyDocumentPolicy';
import type { ActorContext } from '../src/auth/actorContext';

const url = 'postgresql://pravia_release_qa@127.0.0.1:55536/pravia_release_qa?schema=pravia_os';
if (process.env.QA_REAL_DOCUMENTS !== 'AUTHORIZED' || process.env.DATABASE_URL !== url || process.env.PRAVIA_DATABASE_MODE !== 'local') throw Error('EXPLICIT_ISOLATED_ORIGINAL_DOCUMENT_QA_REQUIRED');
const db = new PrismaClient({ datasources: { db: { url } } });
async function main() {
  const manifestPath = await realpath(String(process.env.QA_REVIEW_MANIFEST || ''));
  if (!manifestPath.startsWith('/private/tmp/pravia-document-review-') && !manifestPath.startsWith('/tmp/pravia-document-review-')) throw Error('PRIVATE_QA_MANIFEST_REQUIRED');
  const manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  if (!['IDENTITY', 'PROPERTY', 'CHAT'].includes(manifest.mode) || !Array.isArray(manifest.documents) || !manifest.documents.length || manifest.documents.length > 8) throw Error('INVALID_QA_MANIFEST');
  const docs: DocumentoParaExtraccion[] = [];
  for (const [index, item] of manifest.documents.entries()) {
    const file = await realpath(item.path);
    if (!file.startsWith('/Users/15indicado/Downloads/')) throw Error('ORIGINAL_NOT_IN_AUTHORIZED_DOWNLOADS');
    const ext = path.extname(file).toLowerCase();
    const mime = ({ '.pdf': 'application/pdf', '.docx': 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', '.jpg': 'image/jpeg', '.png': 'image/png' } as Record<string, string>)[ext];
    if (!mime) throw Error('UNSUPPORTED_QA_DOCUMENT');
    docs.push({ buffer: await readFile(file), mimeType: mime, nombreOriginal: path.basename(file), documentoId: `source-${index+1}`, tipoDocumento: item.type || 'OTRO' });
  }
  const stamp = new Date('2026-01-01');
  const org = await db.organization.create({ data: { name: `ORIGINAL DOCUMENT QA ${randomUUID()}` } });
  const user = await db.user.create({ data: { email: `document-qa-${randomUUID()}@pravia.test`, nombre: 'QA', apellido: 'DOCUMENTAL', password_hash: 'NO_LOGIN_DIAGNOSTIC_ACTOR', rol: 'DIRECCION', activo: true } });
  const membership = await db.organizationMembership.create({ data: { organization_id: org.id, user_id: user.id, rol: 'DIRECCION' } });
  await db.aiWallet.create({ data: { organization_id: org.id, balance_minor: 100000n } });
  for (const [model, input, output, cached] of [['gpt-5.4-nano','0.20','1.25','0.02'],['gpt-5.4-mini','0.75','4.50','0.075']]) {
    const source = `https://developers.openai.com/api/docs/models/${model}`;
    await db.aiModelRegistry.upsert({ where: { provider_code_model_code: { provider_code: 'OPENAI', model_code: model } }, update: {}, create: { provider_code: 'OPENAI', model_code: model, capabilities: ['text','image'], quality_tier: model.endsWith('mini') ? 'PREMIUM' : 'ECONOMY', pricing_reference: source } });
    await db.resourceCostVersion.upsert({ where: { resource_code_provider_code_version: { resource_code: `AI_MODEL:${model}`, provider_code: 'OPENAI', version: 1 } }, update: {}, create: { resource_code: `AI_MODEL:${model}`, provider_code: 'OPENAI', unit: 'MILLION_TOKENS', cost_amount: input, currency: 'USD', version: 1, effective_from: stamp, metadata: { output_per_million: output, cached_input_per_million: cached, source, fx_rate: '1', fx_source: 'SYNTHETIC_LOCAL_QA_NOT_COMMERCIAL_FX', fx_as_of: '2026-12-01', fixture: true } } });
  }
  for (const code of ['DOCUMENT_STRUCTURED_EXTRACTION','PROPERTY_DOCUMENT_EXTRACTION']) {
    await db.aiOperationCatalog.upsert({ where: { operation_code: code }, update: {}, create: { operation_code: code, billing_class: 'CUSTOMER_WALLET', required_capability: 'ia.execute', quality_tier: 'ECONOMY', max_input: 100000, max_output: 16384, max_charge_minor: 1000n } });
    await db.aiRoutingPolicyVersion.upsert({ where: { operation_code_version: { operation_code: code, version: 1 } }, update: {}, create: { operation_code: code, version: 1, effective_from: stamp, routing_rules_json: { candidates: [{ providerCode: 'OPENAI', modelCode: 'gpt-5.4-nano' }], escalation_candidates: [{ providerCode: 'OPENAI', modelCode: 'gpt-5.4-mini' }] } } });
    await db.commercialSkuVersion.upsert({ where: { sku_version: { sku: `AI_USAGE:${code}`, version: 1 } }, update: {}, create: { sku: `AI_USAGE:${code}`, kind: 'AI_USAGE', quantity: 1, unit: 'CALL', sale_price_minor: null, min_markup_multiplier: 2, version: 1, effective_from: stamp } });
  }
  const actual = new OpenAiResponsesGatewayAdapter(db);
  let cost = new Prisma.Decimal(0), calls = 0;
  const adapter: AiProviderAdapter = { providerCode: 'OPENAI', execute: async input => {
    if (calls >= 12 || cost.gte(2)) throw Error('LOCAL_QA_COST_OR_CALL_LIMIT');
    calls++;
    let result;
    try { result = await actual.execute(input); }
    catch (error: any) {
      // Transport codes only: never print request bodies, secrets or documents.
      console.error(JSON.stringify({ diagnostic:'PROVIDER_FAILURE', name:error?.name, code:error?.code, cause_code:error?.cause?.code, cause_name:error?.cause?.name }));
      throw error;
    }
    cost = cost.plus(result.providerCostAmount);
    return result as any;
  } };
  const gateway = new AiGateway(db, [adapter]);
  const actor: ActorContext = { userId: user.id, organizationId: org.id, membershipId: membership.id, role: 'DIRECCION', permissions: ['ia.execute'], scope: 'GLOBAL', sessionId: `local-qa-${randomUUID()}` };
  const key = `original-review:${randomUUID()}`;
  const context = { actor, idempotencyKey: key, traceId: key, gateway, fullProfile: true,
    ...(manifest.mode === 'PROPERTY' ? {propertyTarget:propertyTargetFrom(manifest.propertyTarget || {})} : {}) };
  const result = manifest.mode === 'PROPERTY' ? await extraerPredioDesdeDocumento(docs[0], context)
    : await extraerMultiplesDocumentos(docs, { ...context, ...(manifest.mode === 'CHAT' ? { purpose: 'CHAT' as const } : {}) });
  let proposal: unknown;
  if (manifest.mode === 'IDENTITY') {
    const typed = result as Awaited<ReturnType<typeof extraerMultiplesDocumentos>>;
    const sources = partyDocumentSources(docs, typed.tipos_documentales);
    const checked = cotejarIneCurp(typed.campos, { ine:typed.documentos_ine, supporting:typed.curp_cotejo_sources });
    const consolidated = consolidatePartyDocuments(checked.fields, sources);
    const eligible = (typed.domicilios_detectados || []).filter(row => !consolidated.excludedDocumentIds.includes(row.documento_id || ''));
    const resolution = resolvePartyAddresses(eligible, sources, Boolean(consolidated.proposals.nombre_completo), Boolean(typed.errores?.length), documentedPartyName(consolidated.values));
    proposal = { ...consolidated, addresses:consolidateExtractedFields(resolution.fields), observations:[...checked.warnings, ...resolution.observations] };
  }
  const usages = await db.aiUsageEvent.findMany({ where: { organization_id: org.id }, select: { model_code: true, input_tokens: true, output_tokens: true, provider_cost_amount: true, provider_cost_currency: true, status: true } });
  const output = path.join(path.dirname(manifestPath), `${path.basename(manifestPath, '.json')}.result.json`);
  await writeFile(output, JSON.stringify({ mode: manifest.mode, originals: docs.map(d => ({ id: d.documentoId, sha256: createHash('sha256').update(d.buffer).digest('hex') })), result, proposal, usages, cost_usd: cost.toFixed(6), local_ledger_fixture: true, production_certification: false }, null, 2), { mode: 0o600 });
  console.log(JSON.stringify({ diagnostic: manifest.mode, documents: docs.length, calls, models: usages.map(u => u.model_code), cost_usd: cost.toFixed(6), fields: result.campos.length, output, local_only_database: true, synthetic_fx: true }));
}
main().catch(e => { console.error(JSON.stringify({ diagnostic: 'FAILED', code: e.code || e.name })); process.exitCode = 1; }).finally(() => db.$disconnect());

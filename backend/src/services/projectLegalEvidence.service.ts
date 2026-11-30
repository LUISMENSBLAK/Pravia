import type { PrismaClient } from '@prisma/client';
import prisma from '../config/prisma';
import { territoryKey } from '../domain/quoteTerritory';
import { buildEvidencePacket, knowledgeService } from './knowledge.service';

type ReviewAct = { tipo_acto_id: string; tipo_acto: { nombre: string } };
type Actor = { id: string; organizationId: string };

export async function retrieveProjectLegalEvidence(
  actor: Actor,
  acts: readonly ReviewAct[],
  description: string | null,
  date: string,
  db: Pick<PrismaClient, 'configuracionActo'> = prisma,
  library: Pick<typeof knowledgeService, 'retrieve'> = knowledgeService,
) {
  const configs = await db.configuracionActo.findMany({
    where: { organization_id: actor.organizationId, activa: true, tipo_acto_id: { in: acts.map((act) => act.tipo_acto_id) } },
    select: { tipo_acto_id: true, jurisdiccion: true },
  });
  const byAct = new Map(configs.map((row) => [row.tipo_acto_id, row.jurisdiccion ? territoryKey(row.jurisdiccion) : null]));
  const scopes = acts.map((act) => ({ act: act.tipo_acto.nombre, jurisdiction: byAct.get(act.tipo_acto_id) || null }));
  const federal = ['FEDERAL', 'MX-FED'];
  const lookups = new Map<string, string>();
  for (const scope of scopes) {
    if (scope.jurisdiction && !federal.includes(scope.jurisdiction)) {
      lookups.set(scope.jurisdiction, [lookups.get(scope.jurisdiction), scope.act].filter(Boolean).join(' '));
    }
  }
  for (const key of federal) lookups.set(key, acts.map((act) => act.tipo_acto.nombre).join(' '));
  const results = await Promise.all([...lookups].map(async ([jurisdiction, actNames]) => {
    const query = [actNames, 'proyecto escritura notarial', description?.slice(0, 190)].filter(Boolean).join(' ').slice(0, 490);
    const result = await library.retrieve(actor, { query, jurisdiction, legal_date: date, limit: 5 });
    // Even if the repository's search changes, never feed a different state
    // to the reviewer or present unverified readings as legal foundations.
    return result.evidence.filter((item) => territoryKey(item.jurisdiction) === jurisdiction && item.verification_status !== 'PENDIENTE');
  }));
  const unique = new Map<string, (typeof results)[number][number]>();
  for (let index = 0; index < 5; index++) for (const group of results) {
    const row = group[index];
    if (row) unique.set(JSON.stringify([row.source_id, row.version, row.article_heading, row.article_fragment]), row);
  }
  return { ...buildEvidencePacket([...unique.values()], 12), act_scopes: scopes, unstated_jurisdiction: scopes.some((scope) => !scope.jurisdiction) || !scopes.length };
}

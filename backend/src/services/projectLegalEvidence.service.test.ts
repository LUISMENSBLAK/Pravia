import { describe, expect, it, vi } from 'vitest';
import { retrieveProjectLegalEvidence } from './projectLegalEvidence.service';

const actor = { id: 'lawyer', organizationId: 'notary-a' };
const date = '2026-11-30';
const row = (jurisdiction: string, status = 'VERIFICADA') => ({
  source_id: jurisdiction, jurisdiction, verification_status: status, version: 1, article_fragment: 'Fragmento QA',
});
const act = { tipo_acto_id: 'act-a', tipo_acto: { nombre: 'Compraventa' } };

describe('fundamento territorial de la revisión de proyección', () => {
  it('consulta jurisdicción canónica y federal; excluye normas de otro estado y lecturas pendientes', async () => {
    const db = { configuracionActo: { findMany: vi.fn().mockResolvedValue([{ tipo_acto_id: act.tipo_acto_id, jurisdiccion: 'Nayarit' }]) } } as any;
    const retrieve = vi.fn().mockImplementation((_actor, input) => ({
      evidence: input.jurisdiction === 'NAYARIT' ? [row('Nayarit'), row('Jalisco'), row('NAYARIT', 'PENDIENTE')] : [row(input.jurisdiction)],
    }));
    const result = await retrieveProjectLegalEvidence(actor, [act], 'El ejemplo menciona Jalisco', date, db, { retrieve });
    expect(db.configuracionActo.findMany).toHaveBeenCalledWith(expect.objectContaining({ where: { organization_id: actor.organizationId, activa: true, tipo_acto_id: { in: ['act-a'] } } }));
    expect(retrieve.mock.calls.map(([, input]) => input.jurisdiction)).toEqual(['NAYARIT', 'FEDERAL', 'MX-FED']);
    expect(retrieve.mock.calls.every(([, input]) => input.legal_date === date)).toBe(true);
    expect(result.evidence.map((item) => item.jurisdiction)).toEqual(['Nayarit', 'FEDERAL', 'MX-FED']);
    expect(result.act_scopes).toEqual([{ act: 'Compraventa', jurisdiction: 'NAYARIT' }]);
  });

  it('sin jurisdicción declarada no deduce una del texto del machote ni consulta todos los estados', async () => {
    const db = { configuracionActo: { findMany: vi.fn().mockResolvedValue([]) } } as any;
    const retrieve = vi.fn().mockResolvedValue({ evidence: [] });
    const result = await retrieveProjectLegalEvidence(actor, [act], 'Jalisco', date, db, { retrieve });
    expect(retrieve.mock.calls.map(([, input]) => input.jurisdiction)).toEqual(['FEDERAL', 'MX-FED']);
    expect(result).toMatchObject({ status: 'INSUFFICIENT_FOUNDATION', unstated_jurisdiction: true });
  });
});

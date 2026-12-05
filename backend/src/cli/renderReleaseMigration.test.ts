import { describe, expect, it } from 'vitest';
import { pendingReleaseMigrations, releaseMigrationApplies, releaseMigrationUrl, releaseSessionFromExistingPooler } from './renderReleaseMigration';

const historical = '20261126000000_exp006_manual_selection';
const release = ['20261130100000_quote_provisional_client', '20261130101000_quote_property_simulation',
  '20261130102000_exp006_configured_mapping_origin', '20261130103000_predio_page_index_checkpoint',
  '20261201010000_document_review_routing_profile',
  '20261202010000_predio_drafts', '20261204010000_party_draft_classification','20261205010000_party_economic_profile'];
const manifest = new Map([historical, ...release].map(name => [name, 'fixture-hash']));
const applied = (name: string) => ({ migration_name: name, checksum: 'fixture-hash', finished_at: new Date(), rolled_back_at: null });
const prodEnv = { NODE_ENV: 'production' as const, RENDER: 'true', RENDER_SERVICE_ID: 'srv-d9ts149t0dsc73c0e540',
  RENDER_EXTERNAL_HOSTNAME: 'pravia-api.onrender.com', RENDER_GIT_BRANCH: 'main' };

describe('conjunto fijo para la migración de release en Render', () => {
  it('solo se ejecuta en el Web Service correcto, no en un preview, QA ni otro servicio', () => {
    expect(releaseMigrationApplies(prodEnv)).toBe(true);
    for (const patch of [{ IS_PULL_REQUEST: 'true' }, { RENDER_SERVICE_ID: 'otro' }, { RENDER_GIT_BRANCH: 'preview' },
      { RENDER: undefined }, { RENDER_EXTERNAL_HOSTNAME: 'otro.onrender.com' }]) {
      expect(releaseMigrationApplies({ ...prodEnv, ...patch })).toBe(false);
    }
  });
  it('solo acepta la base correcta y no migra por un pool transaccional', () => {
    const raw = 'postgresql://postgres.mkiwijbampubccrpvgga@aws-1-us-east-2.pooler.supabase.com:5432/postgres';
    const url = new URL(releaseMigrationUrl(raw));
    expect(url.searchParams.get('sslmode')).toBe('require');
    expect(url.searchParams.get('schema')).toBe('pravia_os');
    for (const invalid of [raw.replace('mkiwijbampubccrpvgga', 'otro'), raw.replace('5432', '6543'),
      raw.replace('pooler.supabase.com', 'pooler.example.test'), `${raw}?pgbouncer=true`, `${raw}?sslmode=disable`]) {
      expect(() => releaseMigrationUrl(invalid)).toThrow(/^RELEASE_MIGRATION/);
    }
  });
  it('cambia al puerto de sesiones del host exacto ya configurado, sin adivinar región ni clúster', () => {
    const pooled = 'postgresql://postgres.mkiwijbampubccrpvgga@aws-1-us-east-2.pooler.supabase.com:6543/postgres?pgbouncer=true';
    const url = new URL(releaseSessionFromExistingPooler(pooled));
    expect(url.hostname).toBe(new URL(pooled).hostname);
    expect(url.port).toBe('5432');
    expect(url.searchParams.has('pgbouncer')).toBe(false);
    expect(() => releaseSessionFromExistingPooler(pooled.replace('mkiwijbampubccrpvgga', 'otro'))).toThrow('RELEASE_MIGRATION_TARGET_MISMATCH');
  });
  it('permite sólo el conjunto aprobado o el resto de un avance ordenado, e ignora un baseline histórico exitoso adicional', () => {
    const rows = [applied(historical), applied('baseline_historico')];
    expect(pendingReleaseMigrations(manifest, rows)).toEqual(release);
    expect(pendingReleaseMigrations(manifest, [...rows, applied(release[0])])).toEqual(release.slice(1));
    expect(pendingReleaseMigrations(manifest, [...rows, ...release.map(applied)])).toEqual([]);
    expect(() => pendingReleaseMigrations(manifest, [...rows, applied(release[1])])).toThrow('RELEASE_MIGRATION_UNEXPECTED_PENDING');
    expect(() => pendingReleaseMigrations(manifest, [])).toThrow('RELEASE_MIGRATION_UNEXPECTED_PENDING');
    expect(() => pendingReleaseMigrations(new Map([...manifest, ['20261215000000_otra', 'hash']]), rows)).toThrow('RELEASE_MIGRATION_UNEXPECTED_PENDING');
  });
  it('detiene el arranque si hubo una aplicación fallida o cambió un archivo aplicado', () => {
    expect(() => pendingReleaseMigrations(manifest, [applied(historical), { ...applied(release[0]), finished_at: null }])).toThrow('RELEASE_MIGRATION_LEDGER_FAILED');
    expect(() => pendingReleaseMigrations(manifest, [{ ...applied(historical), checksum: 'no coincide' }])).toThrow('RELEASE_MIGRATION_CHECKSUM_MISMATCH');
  });
  it('desde el corte anterior sólo admite la clasificación y después el perfil económico',()=>{
    const rows=[applied(historical), ...release.slice(0,-2).map(applied)];
    const predio='20261204010000_party_draft_classification', party='20261205010000_party_economic_profile';
    expect(pendingReleaseMigrations(manifest,rows)).toEqual([predio,party]);
    expect(pendingReleaseMigrations(manifest,[...rows,applied(predio)])).toEqual([party]);
    expect(() => pendingReleaseMigrations(manifest,[...rows,applied(party)])).toThrow('RELEASE_MIGRATION_UNEXPECTED_PENDING');
    expect(pendingReleaseMigrations(manifest,[...rows,applied(predio),applied(party)])).toEqual([]);
  });
});

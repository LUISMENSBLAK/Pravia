import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { PrismaClient } from '@prisma/client';
import { resolveRuntimeConfig, supabaseProjectRefFromDatabaseUrl, supabaseProjectRefFromStorageUrl } from '../config/runtime';
import { urlWithSchema } from './prismaSafe';

const release = [
  '20261130100000_quote_provisional_client',
  '20261130101000_quote_property_simulation',
  '20261130102000_exp006_configured_mapping_origin',
  '20261130103000_predio_page_index_checkpoint',
] as const;
const projectRef = 'mkiwijbampubccrpvgga';
const serviceId = 'srv-d9ts149t0dsc73c0e540';
type LedgerRow = { migration_name: string; checksum: string; finished_at: Date | null; rolled_back_at: Date | null };

export function releaseMigrationApplies(env: NodeJS.ProcessEnv) {
  return env.NODE_ENV === 'production' && env.RENDER === 'true' && env.RENDER_SERVICE_ID === serviceId
    && env.RENDER_EXTERNAL_HOSTNAME === 'pravia-api.onrender.com' && env.RENDER_GIT_BRANCH === 'main'
    && env.IS_PULL_REQUEST !== 'true';
}

export function releaseMigrationUrl(raw: string | undefined) {
  const parsed = new URL(urlWithSchema(raw, 'pravia_os'));
  const officialHost = parsed.hostname === `db.${projectRef}.supabase.co` || /^aws-\d+-[a-z0-9-]+\.pooler\.supabase\.com$/.test(parsed.hostname);
  if (!officialHost || supabaseProjectRefFromDatabaseUrl(parsed.toString()) !== projectRef
    || (parsed.port && parsed.port !== '5432') || parsed.pathname !== '/postgres'
    || parsed.searchParams.get('pgbouncer') === 'true') {
    throw new Error('RELEASE_MIGRATION_TARGET_MISMATCH');
  }
  const sslMode = parsed.searchParams.get('sslmode');
  if (sslMode && !['require', 'verify-ca', 'verify-full'].includes(sslMode)) throw new Error('RELEASE_MIGRATION_TLS_REQUIRED');
  if (!sslMode) parsed.searchParams.set('sslmode', 'require');
  return parsed.toString();
}

export function pendingReleaseMigrations(manifest: ReadonlyMap<string, string>, rows: readonly LedgerRow[]) {
  if (release.some(name => !manifest.has(name))) throw new Error('RELEASE_MIGRATION_MANIFEST_INCOMPLETE');
  if (rows.some(row => !row.finished_at && !row.rolled_back_at)) throw new Error('RELEASE_MIGRATION_LEDGER_FAILED');
  const applied = new Map<string, string>();
  for (const row of rows.filter(item => item.finished_at && !item.rolled_back_at && manifest.has(item.migration_name))) {
    if (applied.has(row.migration_name) || manifest.get(row.migration_name) !== row.checksum) {
      throw new Error('RELEASE_MIGRATION_CHECKSUM_MISMATCH');
    }
    applied.set(row.migration_name, row.checksum);
  }
  const pending = [...manifest.keys()].filter(name => !applied.has(name)).sort();
  // Only an ordered tail of this release is allowed (including an already-completed release).
  if (pending.length > release.length
    || (pending.length > 0 && !release.slice(-pending.length).every((name, index) => name === pending[index]))) {
    throw new Error('RELEASE_MIGRATION_UNEXPECTED_PENDING');
  }
  return pending;
}

const ledger = (db: PrismaClient) => db.$queryRaw<LedgerRow[]>`
  SELECT migration_name, checksum, finished_at, rolled_back_at FROM pravia_os._prisma_migrations
`;

async function main() {
  if (!releaseMigrationApplies(process.env)) return;
  const config = resolveRuntimeConfig();
  if (config.database.primary !== 'cloud' || config.database.schema !== 'pravia_os'
    || supabaseProjectRefFromDatabaseUrl(config.database.url) !== projectRef
    || supabaseProjectRefFromStorageUrl(process.env.SUPABASE_URL) !== projectRef) {
    throw new Error('RELEASE_MIGRATION_TARGET_MISMATCH');
  }
  const url = releaseMigrationUrl(config.database.directUrl);
  const root = join(process.cwd(), 'prisma', 'migrations');
  const manifest = new Map(readdirSync(root, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => [entry.name, createHash('sha256').update(readFileSync(join(root, entry.name, 'migration.sql'))).digest('hex')]));
  const db = new PrismaClient({ datasourceUrl: url });
  try {
    const pending = pendingReleaseMigrations(manifest, await ledger(db));
    if (pending.length) {
      console.info(`[render-release] Applying ${pending.length} allowlisted migrations`);
      // Reuse Prisma's own advisory lock and ledger; never run ad hoc SQL or print database URLs.
      const applied = spawnSync(process.execPath, [require.resolve('prisma/build/index.js'), 'migrate', 'deploy'], {
        env: { ...process.env, DATABASE_URL: url, DIRECT_URL: url },
        encoding: 'utf8', timeout: 90_000, maxBuffer: 1024 * 1024,
      });
      if (applied.status !== 0 || applied.error) {
        const code = applied.stderr?.match(/\bP[0-9]{4}\b/)?.[0];
        throw new Error(code ? `RELEASE_MIGRATION_PRISMA_${code}` : 'RELEASE_MIGRATION_PRISMA_FAILED');
      }
    }
    if (pendingReleaseMigrations(manifest, await ledger(db)).length) throw new Error('RELEASE_MIGRATIONS_REMAIN_PENDING');
    console.info('[render-release] Database migration history verified; API startup allowed');
  } finally { await db.$disconnect(); }
}

if (require.main === module) {
  void main().catch((error: unknown) => {
    const value = error instanceof Error ? error.message : '';
    const code = /^RELEASE_MIGRATION[A-Z0-9_]+$/.test(value) ? value : 'RELEASE_MIGRATION_PREFLIGHT_FAILED';
    console.error(`[render-release] ${code}; API startup blocked`);
    process.exitCode = 1;
  });
}

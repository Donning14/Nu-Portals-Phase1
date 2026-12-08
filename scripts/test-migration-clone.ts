import { existsSync, readFileSync } from 'node:fs';
import { neon } from '@neondatabase/serverless';
import { DISCOVERY_TABLES, splitSqlStatements } from '../server/database/sql-statements';

function loadDatabaseUrl() {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  for (const file of ['.dev.vars', '.env']) {
    if (!existsSync(file)) continue;
    for (const line of readFileSync(file, 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)) {
      if (line.startsWith('DATABASE_URL=')) return line.slice('DATABASE_URL='.length).trim();
    }
  }
  throw new Error('DATABASE_URL required');
}

function rows<T>(result: unknown): T[] {
  const value = result as { rows?: T[] } | T[];
  return Array.isArray(value) ? value : value.rows || [];
}

const schema = 'mig_clone_ai_discovery';
const sql = neon(loadDatabaseUrl());
const migration = readFileSync('server/database/migrations/008_ai_business_discovery.sql', 'utf8');
const publicRefs = new Set(['organizations', 'users']);

function qualifyStatement(statement: string) {
  let next = statement;
  next = next.replace(/CREATE TABLE IF NOT EXISTS ([a-z_]+)/g, `CREATE TABLE IF NOT EXISTS ${schema}.$1`);
  next = next.replace(/CREATE UNIQUE INDEX IF NOT EXISTS ([a-z_]+) ON ([a-z_]+)/g, `CREATE UNIQUE INDEX IF NOT EXISTS $1 ON ${schema}.$2`);
  next = next.replace(/CREATE INDEX IF NOT EXISTS ([a-z_]+) ON ([a-z_]+)/g, `CREATE INDEX IF NOT EXISTS $1 ON ${schema}.$2`);
  next = next.replace(/INSERT INTO ([a-z_]+)/g, `INSERT INTO ${schema}.$1`);
  next = next.replace(/ALTER TABLE ([a-z_]+)/g, `ALTER TABLE ${schema}.$1`);
  next = next.replace(/REFERENCES ([a-z_]+)\s*\(/g, (_match, table: string) => (
    publicRefs.has(table) ? `REFERENCES ${table}(` : `REFERENCES ${schema}.${table}(`
  ));
  next = next.replace(/GRANT USAGE ON SCHEMA public/g, `GRANT USAGE ON SCHEMA ${schema}`);
  next = next.replace(/EXECUTE format\('ALTER TABLE %I /g, `EXECUTE format('ALTER TABLE ${schema}.%I `);
  next = next.replace(/CREATE POLICY %I ON %I /g, `CREATE POLICY %I ON ${schema}.%I `);
  next = next.replace(
    /GRANT SELECT, INSERT, UPDATE ON([\s\S]*?)TO nu_portals_runtime/,
    (_match, tables: string) => `GRANT SELECT, INSERT, UPDATE ON ${tables.replace(/([a-z_]+)/g, `${schema}.$1`)} TO nu_portals_runtime`,
  );
  next = next.replace(
    /REVOKE DELETE ON ([a-z_,\s]+) FROM nu_portals_runtime/,
    (_match, tables: string) => `REVOKE DELETE ON ${tables.replace(/([a-z_]+)/g, `${schema}.$1`)} FROM nu_portals_runtime`,
  );
  return next;
}

const statements = splitSqlStatements(migration).map(qualifyStatement);

const beforeOrgs = rows<{ n: number }>(await sql.query('SELECT count(*)::int AS n FROM public.organizations'))[0]?.n;
const beforeUsers = rows<{ n: number }>(await sql.query('SELECT count(*)::int AS n FROM public.users'))[0]?.n;
const beforePublicDiscovery = rows<{ table_name: string }>(
  await sql.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name = ANY($1) ORDER BY table_name",
    [DISCOVERY_TABLES as unknown as string[]],
  ),
).map((row) => row.table_name);

await sql.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
await sql.query(`CREATE SCHEMA ${schema}`);

async function applyToClone() {
  for (const statement of statements) {
    await sql.query(statement);
  }
}

try {
  await applyToClone();
  await applyToClone();
} catch (error) {
  await sql.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  throw error;
}

const cloned = rows<{ table_name: string }>(
  await sql.query('SELECT table_name FROM information_schema.tables WHERE table_schema = $1 ORDER BY table_name', [schema]),
).map((row) => row.table_name);

const missing = DISCOVERY_TABLES.filter((name) => !cloned.includes(name));
if (missing.length) {
  await sql.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
  throw new Error(`Clone missing tables: ${missing.join(', ')}`);
}

const publicDiscovery = rows<{ table_name: string }>(
  await sql.query(
    "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name = ANY($1)",
    [DISCOVERY_TABLES as unknown as string[]],
  ),
);
const afterOrgs = rows<{ n: number }>(await sql.query('SELECT count(*)::int AS n FROM public.organizations'))[0]?.n;
const afterUsers = rows<{ n: number }>(await sql.query('SELECT count(*)::int AS n FROM public.users'))[0]?.n;

await sql.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);

const restored = rows<{ n: number }>(
  await sql.query('SELECT count(*) FROM information_schema.schemata WHERE schema_name = $1', [schema]),
)[0] as { count?: string } | undefined;

const afterPublicDiscovery = publicDiscovery.map((row) => row.table_name).sort();
if (afterPublicDiscovery.join(',') !== beforePublicDiscovery.join(',')) {
  throw new Error('Public discovery tables changed during clone test');
}
if (beforeOrgs !== afterOrgs || beforeUsers !== afterUsers) {
  throw new Error('Existing organization or user counts changed during clone test');
}
if (Number(restored?.count || 0) !== 0) {
  throw new Error('Clone schema was not dropped');
}

const vector = rows<{ installed_version: string | null }>(
  await sql.query("SELECT installed_version FROM pg_available_extensions WHERE name='vector'"),
)[0];

console.log(JSON.stringify({
  ok: true,
  clonedTables: cloned.length,
  existingOrgs: afterOrgs,
  existingUsers: afterUsers,
  restored: true,
  vectorInstalled: Boolean(vector?.installed_version),
  publicDiscoveryTables: afterPublicDiscovery.length,
  publicDiscoveryUnchanged: true,
}));

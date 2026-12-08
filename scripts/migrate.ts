import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { neon } from '@neondatabase/serverless';
import { splitSqlStatements } from '../server/database/sql-statements';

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

type Journal = { entries: { tag: string }[] };

const allowPublic = process.env.ALLOW_PUBLIC_MIGRATION === 'true';
const databaseUrl = loadDatabaseUrl();
const sql = neon(databaseUrl);
const journal = JSON.parse(readFileSync('server/database/migrations/meta/_journal.json', 'utf8')) as Journal;

async function tableExists(name: string) {
  const rows = await sql.query(
    'SELECT 1 FROM information_schema.tables WHERE table_schema = $1 AND table_name = $2',
    ['public', name],
  );
  const list = (rows as { rows?: unknown[] }).rows || rows;
  return Boolean((list as unknown[])[0]);
}

if (!allowPublic) {
  throw new Error('Refusing to migrate public schema. Set ALLOW_PUBLIC_MIGRATION=true after a successful clone test. Never run this against production without explicit approval.');
}

await sql.query('CREATE SCHEMA IF NOT EXISTS drizzle');
await sql.query(`CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (
  id serial PRIMARY KEY,
  hash text NOT NULL,
  created_at bigint
)`);

for (const entry of journal.entries) {
  const file = `server/database/migrations/${entry.tag}.sql`;
  const contents = readFileSync(file, 'utf8');
  const hash = createHash('sha256').update(contents).digest('hex');
  const applied = await sql.query('SELECT hash FROM drizzle.__drizzle_migrations WHERE hash = $1', [hash]);
  const appliedRows = ((applied as { rows?: unknown[] }).rows || applied) as { hash?: string }[];
  if (appliedRows[0]) {
    console.log(`Already applied ${entry.tag}`);
    continue;
  }
  if (entry.tag === '0000_init' && (await tableExists('organizations'))) {
    await sql.query('INSERT INTO drizzle.__drizzle_migrations(hash, created_at) VALUES($1, $2)', [hash, Date.now()]);
    console.log('Skipped 0000_init because organizations already exist.');
    continue;
  }
  for (const statement of splitSqlStatements(contents)) {
    await sql.query(statement);
  }
  await sql.query('INSERT INTO drizzle.__drizzle_migrations(hash, created_at) VALUES($1, $2)', [hash, Date.now()]);
  console.log(`Applied ${entry.tag}`);
}
console.log('Tracked migrations complete.');

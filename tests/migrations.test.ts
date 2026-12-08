import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DISCOVERY_TABLES, splitSqlStatements } from '../server/database/sql-statements';

const sql = readFileSync('server/database/migrations/008_ai_business_discovery.sql', 'utf8');
const journal = JSON.parse(readFileSync('server/database/migrations/meta/_journal.json', 'utf8')) as { entries: { tag: string }[] };

describe('tracked discovery migration', () => {
  it('is registered after the existing bootstrap and lifecycle files', () => {
    expect(journal.entries.map((entry) => entry.tag)).toEqual([
      '0000_init',
      '006_staff_invitations',
      '007_simulation_intake',
      '008_ai_business_discovery',
    ]);
  });

  it('is additive and idempotent', () => {
    const executable = sql.replace(/^\s*--.*$/gm, '');
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS business_profiles/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS guest_discovery_sessions/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS integration_outbox/);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS webhook_receipts/);
    expect(sql).toMatch(/CREATE EXTENSION IF NOT EXISTS vector/);
    expect(executable).not.toMatch(/\bDROP TABLE\b/i);
    expect(executable).not.toMatch(/\bTRUNCATE\b/i);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(sql).toMatch(/nu_portals_runtime/);
    for (const table of DISCOVERY_TABLES) {
      expect(sql).toContain(table);
    }
  });

  it('keeps dollar-quoted grant blocks intact when split', () => {
    const statements = splitSqlStatements(sql);
    expect(statements.length).toBeGreaterThan(10);
    expect(statements.some((statement) => statement.includes('CREATE ROLE nu_portals_runtime'))).toBe(true);
    expect(statements.every((statement) => !statement.includes('DROP TABLE'))).toBe(true);
  });

  it('does not instruct the bootstrap runner to rebuild existing databases', () => {
    const migrate = readFileSync('scripts/migrate.ts', 'utf8');
    expect(migrate).toContain('ALLOW_PUBLIC_MIGRATION');
    expect(migrate).toContain('0000_init');
    expect(migrate).toContain('organizations already exist');
  });
});

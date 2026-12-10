import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const flags = readFileSync('shared/flags.ts', 'utf8');
const wrangler = readFileSync('wrangler.jsonc', 'utf8');
const kitMatrixPath = '../nu-portals-kit/04-test-cases.md';
const kitReportPath = '../nu-portals-kit/IMPLEMENTATION-PROGRESS.md';
const hasKit = existsSync(kitMatrixPath) && existsSync(kitReportPath);

describe('Phase 10 release matrix coverage', () => {
  it('keeps the discovery feature flag off in Worker vars', () => {
    expect(flags).toContain('isAiDiscoveryEnabled');
    expect(wrangler).toMatch(/"AI_DISCOVERY_ENABLED":\s*"false"/);
    expect(wrangler).toContain('nu-portals-staging');
    expect(wrangler).toContain('"routes": []');
    expect(wrangler).toContain('custom_domain');
  });

  it.skipIf(!hasKit)('lists T01–T24 in the local kit when present', () => {
    const matrix = readFileSync(kitMatrixPath, 'utf8');
    for (let i = 1; i <= 24; i += 1) {
      const id = `T${String(i).padStart(2, '0')}`;
      expect(matrix).toContain(`| ${id} `);
    }
  });

  it.skipIf(!hasKit)('records rollback rehearsal as a release gate when the kit is present', () => {
    const matrix = readFileSync(kitMatrixPath, 'utf8');
    const report = readFileSync(kitReportPath, 'utf8');
    expect(matrix).toContain('T22');
    expect(report).toMatch(/Phase 10|rollback/i);
  });
});

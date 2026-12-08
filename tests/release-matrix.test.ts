import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const matrix = readFileSync('../nu-portals-kit/04-test-cases.md', 'utf8');
const report = readFileSync('../nu-portals-kit/IMPLEMENTATION-PROGRESS.md', 'utf8');
const flags = readFileSync('shared/flags.ts', 'utf8');
const wrangler = readFileSync('wrangler.jsonc', 'utf8');

describe('Phase 10 release matrix coverage', () => {
  it('still lists T01–T24 in the kit', () => {
    for (let i = 1; i <= 24; i += 1) {
      const id = `T${String(i).padStart(2, '0')}`;
      expect(matrix).toContain(`| ${id} `);
    }
  });

  it('keeps the discovery feature flag off in Worker vars', () => {
    expect(flags).toContain('isAiDiscoveryEnabled');
    expect(wrangler).toMatch(/"AI_DISCOVERY_ENABLED":\s*"false"/);
    expect(wrangler).toContain('nu-portals-staging');
    expect(wrangler).toContain('custom_domain');
  });

  it('records rollback rehearsal as a release gate, not an automated pass', () => {
    expect(matrix).toContain('T22');
    expect(report).toMatch(/Phase 10|rollback/i);
  });
});

import { describe, expect, it } from 'vitest';
import { buildDiscoveryReport, computeCapacityRoi, UNKNOWN } from '../shared/report';
import { createMemoryDiscoveryStore } from '../services/discovery-agent/src/store';
import { executeAllowlistedTool } from '../services/discovery-agent/src/tools';
import type { ServiceAssertion } from '../shared/service-assertion';

const tenantClaims: ServiceAssertion = {
  iss: 'nu-portals-gateway',
  aud: 'discovery-agent',
  iat: 1,
  exp: 9_999_999_999,
  nonce: 'n'.repeat(16),
  requestId: 'req-report-1',
  scope: 'tenant',
  sessionId: '11111111-1111-4111-8111-111111111111',
  userId: '22222222-2222-4222-8222-222222222222',
  organizationId: '33333333-3333-4333-8333-333333333333',
  permissions: ['discovery.use', 'discovery.read'],
};

describe('deterministic ROI', () => {
  it('computes $10,920 gross annual capacity for 6h/week at $35/h', () => {
    const roi = computeCapacityRoi({ weeklyHoursSaved: 6, hourlyCostUsd: 35 });
    expect(roi.grossAnnualCapacityValueUsd).toBe(10920);
    expect(roi.cashSavingsAnnualUsd).toBe(UNKNOWN);
    expect(roi.guaranteedRoi).toBe(false);
    expect(roi.assumptions.some((item) => /52/.test(item))).toBe(true);
    expect(roi.unknowns).toContain('annualRecurringCostUsd');
    expect(roi.unknowns).toContain('cashSavingsAnnualUsd');
  });

  it('keeps missing metrics unknown and does not invent a result', () => {
    const report = buildDiscoveryReport({
      facts: [{ fieldKey: 'industry', value: 'Healthcare', source: 'customer_reported' }],
    });
    expect(report.metrics.grossAnnualCapacityValueUsd).toBe(UNKNOWN);
    expect(report.metrics.weeklyHoursSaved).toBe(UNKNOWN);
    expect(report.recommendation).toBeNull();
    expect(report.inventedResults).toBe(false);
    expect(report.metrics.unknowns).toEqual(expect.arrayContaining(['weeklyHoursSaved', 'hourlyCostUsd']));
  });

  it('subtracts reported recurring cost from capacity and still is not cash', () => {
    const roi = computeCapacityRoi({ weeklyHoursSaved: 6, hourlyCostUsd: 35, annualRecurringCostUsd: 920 });
    expect(roi.netAnnualCapacityValueUsd).toBe(10000);
    expect(roi.cashSavingsAnnualUsd).toBe(UNKNOWN);
  });
});

describe('generate_report tool', () => {
  it('saves an immutable next version from known hours and rate', async () => {
    const store = createMemoryDiscoveryStore({
      claims: tenantClaims,
      consentGranted: true,
      initialState: {
        turn: 1,
        askedFields: [],
        knownFields: { weeklyHoursSaved: 6, hourlyCostUsd: 35 },
      },
    });
    const first = await executeAllowlistedTool('generate_report', {}, { claims: tenantClaims, store }) as { version: number; payload: { metrics: { grossAnnualCapacityValueUsd: number } } };
    const second = await executeAllowlistedTool('generate_report', { notes: 'Pilot only' }, { claims: tenantClaims, store }) as { version: number };
    expect(first.version).toBe(1);
    expect(second.version).toBe(2);
    expect(first.payload.metrics.grossAnnualCapacityValueUsd).toBe(10920);
  });
});

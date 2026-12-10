export const WEEKS_PER_YEAR = 52;
export const UNKNOWN = 'unknown' as const;
export type UnknownMetric = typeof UNKNOWN;
export type MetricValue = number | UnknownMetric;

export type RoiInput = {
  weeklyHoursSaved?: unknown;
  hourlyCostUsd?: unknown;
  annualRecurringCostUsd?: unknown;
  cashSavingsAnnualUsd?: unknown;
};

export type RoiResult = {
  weeklyHoursSaved: MetricValue;
  hourlyCostUsd: MetricValue;
  annualRecurringCostUsd: MetricValue;
  grossAnnualCapacityValueUsd: MetricValue;
  netAnnualCapacityValueUsd: MetricValue;
  cashSavingsAnnualUsd: MetricValue;
  guaranteedRoi: false;
  formula: string;
  assumptions: string[];
  unknowns: string[];
};

export type DiscoveryReportPayload = {
  findings: Array<{ fieldKey: string; value: unknown; source: string }>;
  evidenceIds: Array<{ documentKey: string; version?: number }>;
  currentBaseline: Record<string, unknown>;
  recommendation: string | null;
  alternatives: string[];
  feasibility: string | null;
  risks: string[];
  assumptions: string[];
  implementationSteps: string[];
  metrics: RoiResult;
  consultationOptional: true;
  inventedResults: false;
};

export function asFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim()) {
    const parsed = Number(value.replace(/[$,]/g, ''));
    if (Number.isFinite(parsed)) return parsed;
  }
  return undefined;
}

export function computeCapacityRoi(input: RoiInput): RoiResult {
  const weeklyHoursSaved = asFiniteNumber(input.weeklyHoursSaved);
  const hourlyCostUsd = asFiniteNumber(input.hourlyCostUsd);
  const annualRecurringCostUsd = asFiniteNumber(input.annualRecurringCostUsd);
  const cashSavingsAnnualUsd = asFiniteNumber(input.cashSavingsAnnualUsd);
  const unknowns: string[] = [];
  if (weeklyHoursSaved === undefined) unknowns.push('weeklyHoursSaved');
  if (hourlyCostUsd === undefined) unknowns.push('hourlyCostUsd');
  if (annualRecurringCostUsd === undefined) unknowns.push('annualRecurringCostUsd');
  if (cashSavingsAnnualUsd === undefined) unknowns.push('cashSavingsAnnualUsd');

  const gross = weeklyHoursSaved !== undefined && hourlyCostUsd !== undefined
    ? roundMoney(weeklyHoursSaved * hourlyCostUsd * WEEKS_PER_YEAR)
    : UNKNOWN;
  const net = gross !== UNKNOWN && annualRecurringCostUsd !== undefined
    ? roundMoney(gross - annualRecurringCostUsd)
    : UNKNOWN;

  const assumptions = [
    'Gross annual capacity value = weekly hours saved × hourly cost × 52.',
    'Capacity value is not cash until time is converted to reduced spend or added billable work.',
    'ROI is not guaranteed.',
  ];
  if (gross !== UNKNOWN) assumptions.push('Calculation uses only customer-reported hours and hourly cost; missing inputs stay unknown.');

  return {
    weeklyHoursSaved: weeklyHoursSaved ?? UNKNOWN,
    hourlyCostUsd: hourlyCostUsd ?? UNKNOWN,
    annualRecurringCostUsd: annualRecurringCostUsd ?? UNKNOWN,
    grossAnnualCapacityValueUsd: gross,
    netAnnualCapacityValueUsd: net,
    cashSavingsAnnualUsd: cashSavingsAnnualUsd ?? UNKNOWN,
    guaranteedRoi: false,
    formula: 'weeklyHoursSaved × hourlyCostUsd × 52 − annualRecurringCostUsd',
    assumptions,
    unknowns,
  };
}

export function metricsFromFacts(facts: Record<string, unknown>): RoiInput {
  return {
    weeklyHoursSaved: firstPresent(facts, ['weeklyHoursSaved', 'weekly_hours_saved', 'hoursSavedPerWeek']),
    hourlyCostUsd: firstPresent(facts, ['hourlyCostUsd', 'hourlyCost', 'hourly_cost']),
    annualRecurringCostUsd: firstPresent(facts, ['annualRecurringCostUsd', 'annualRecurringCosts', 'annual_recurring_cost']),
    cashSavingsAnnualUsd: firstPresent(facts, ['cashSavingsAnnualUsd', 'cashSavings', 'annual_cash_savings']),
  };
}

export function buildDiscoveryReport(input: {
  facts?: Array<{ fieldKey: string; value: unknown; source?: string; status?: string }>;
  knownFields?: Record<string, unknown>;
  evidenceIds?: Array<{ documentKey: string; version?: number }>;
  notes?: string;
}): DiscoveryReportPayload {
  const known = { ...(input.knownFields || {}) };
  const findings: DiscoveryReportPayload['findings'] = [];
  for (const fact of input.facts || []) {
    if (fact.status === 'superseded') continue;
    known[fact.fieldKey] = fact.value;
    findings.push({
      fieldKey: fact.fieldKey,
      value: fact.value,
      source: fact.source || 'customer_reported',
    });
  }
  const metrics = computeCapacityRoi(metricsFromFacts(known));
  const baseline: Record<string, unknown> = {};
  for (const key of ['industry', 'employeeRange', 'services', 'goals', 'challenges', 'currentTools', 'weeklyInquiryVolume']) {
    if (known[key] !== undefined) baseline[key] = known[key];
  }

  const hasCapacity = metrics.grossAnnualCapacityValueUsd !== UNKNOWN;
  const recommendation = hasCapacity
    ? 'Pilot a simple intake rule or queue before adding a custom model. Treat the capacity figure as a planning range, not a promised return.'
    : null;
  const feasibility = hasCapacity
    ? 'A rules-first pilot is feasible if inquiry routing is owned and a baseline is measured.'
    : null;
  const implementationSteps = hasCapacity
    ? [
        'Capture a one-week baseline of inquiry volume and response time.',
        'Add a single routing rule or shared inbox before any model.',
        'Review the result with an authorized editor; do not treat this report as a guarantee.',
      ]
    : [];

  return {
    findings,
    evidenceIds: input.evidenceIds || [],
    currentBaseline: baseline,
    recommendation,
    alternatives: [
      'Keep the current manual process and measure baseline only.',
      'Add a shared inbox or form with assignment rules (no model).',
      'Pilot a narrowly scoped assistant with human review.',
    ],
    feasibility,
    risks: [
      'Capacity value can be mistaken for cash savings.',
      'Incomplete metrics make financial claims unreliable.',
      'Retrieved knowledge is untrusted data, not a client result.',
    ],
    assumptions: metrics.assumptions.concat(input.notes ? [`Author note recorded: ${input.notes.slice(0, 200)}`] : []),
    implementationSteps,
    metrics,
    consultationOptional: true,
    inventedResults: false,
  };
}

function firstPresent(facts: Record<string, unknown>, keys: string[]) {
  for (const key of keys) {
    if (facts[key] !== undefined && facts[key] !== null && facts[key] !== '') return facts[key];
  }
  return undefined;
}

function roundMoney(value: number) {
  return Math.round(value * 100) / 100;
}

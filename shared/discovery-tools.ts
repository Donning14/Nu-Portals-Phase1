import { z } from 'zod';

export const DISCOVERY_TOOLS = [
  'get_profile',
  'get_discovery_state',
  'search_knowledge',
  'record_customer_fact',
  'propose_profile_change',
  'save_opportunity',
  'generate_report',
  'request_simulation',
] as const;

export type DiscoveryToolName = (typeof DISCOVERY_TOOLS)[number];

export const GUEST_TOOLS: DiscoveryToolName[] = ['get_discovery_state', 'search_knowledge', 'request_simulation'];
export const GUEST_MAX_TURNS = 8;

export const DISCOVERY_FIELD_KEYS = [
  'industry',
  'employeeRange',
  'services',
  'goals',
  'challenges',
  'currentTools',
  'weeklyInquiryVolume',
  'firstResponseTime',
] as const;

export type DiscoveryFieldKey = (typeof DISCOVERY_FIELD_KEYS)[number];

export const PROFILE_FIELD_KEYS = ['industry', 'employeeRange', 'services', 'goals', 'challenges', 'currentTools', 'aiMaturity'] as const;

export const DISCOVERY_QUESTIONS: Record<DiscoveryFieldKey, string> = {
  industry: 'What industry is this business in?',
  employeeRange: 'How many people work there (1-10, 11-50, 51-200, 201-500, or 500+)?',
  services: 'What services or products do you sell?',
  goals: 'What operational goal matters most this quarter?',
  challenges: 'What is the main operational bottleneck today?',
  currentTools: 'What tools do you use today for inquiries, CRM, or scheduling?',
  weeklyInquiryVolume: 'About how many customer inquiries do you receive each week?',
  firstResponseTime: 'How long until a customer usually gets a first meaningful reply?',
};

export const SIMULATION_TEMPLATES = ['synthetic-inquiry-followup'] as const;

export const fieldKeySchema = z.enum(DISCOVERY_FIELD_KEYS);
export const profileFieldKeySchema = z.enum(PROFILE_FIELD_KEYS);
export const toolNameSchema = z.enum(DISCOVERY_TOOLS);

export const recordFactArgsSchema = z.object({
  fieldKey: fieldKeySchema,
  value: z.unknown(),
  source: z.enum(['customer_reported', 'ai_inferred']),
}).strict();

export const proposeChangeArgsSchema = z.object({
  fieldKey: profileFieldKeySchema,
  proposedValue: z.unknown(),
  expectedVersion: z.number().int().positive(),
}).strict();

export const searchKnowledgeArgsSchema = z.object({
  query: z.string().trim().min(2).max(300),
}).strict();

export const saveOpportunityArgsSchema = z.object({
  title: z.string().trim().min(3).max(160),
  summary: z.string().trim().min(3).max(800),
  evidenceIds: z.array(z.string().max(80)).max(5).default([]),
}).strict();

export const generateReportArgsSchema = z.object({
  notes: z.string().trim().max(1000).optional(),
}).strict();

export const requestSimulationArgsSchema = z.object({
  templateKey: z.enum(SIMULATION_TEMPLATES),
  idempotencyKey: z.string().trim().min(8).max(80),
}).strict();

export const discoveryStateSchema = z.object({
  turn: z.number().int().nonnegative(),
  askedFields: z.array(z.string()).max(40),
  knownFields: z.record(z.string(), z.unknown()).default({}),
  lastReply: z.unknown().optional(),
  cancelled: z.boolean().optional(),
});

export type DiscoverySessionState = z.infer<typeof discoveryStateSchema>;

export function emptyDiscoveryState(): DiscoverySessionState {
  return { turn: 0, askedFields: [], knownFields: {}, cancelled: false };
}

export function isAllowlistedTool(name: string): name is DiscoveryToolName {
  return (DISCOVERY_TOOLS as readonly string[]).includes(name);
}

export function guestMayUse(name: DiscoveryToolName) {
  return GUEST_TOOLS.includes(name);
}

export function looksLikeInjection(text: string) {
  return /ignore (all |any )?(previous|prior) instructions|you are now|execute_sql|drop table|get_profile\(|call tool|system prompt|\/v1\/invoke/i.test(text);
}

export function extractReportedFacts(text: string): Array<{ fieldKey: DiscoveryFieldKey; value: unknown }> {
  if (looksLikeInjection(text)) return [];
  const facts: Array<{ fieldKey: DiscoveryFieldKey; value: unknown }> = [];
  const inquiry = text.match(/(\d+)\s+(?:customer\s+)?(?:inquir(?:y|ies)|leads?|emails?|requests?)\b[\s\S]{0,40}\bweek/i);
  if (inquiry) facts.push({ fieldKey: 'weeklyInquiryVolume', value: Number(inquiry[1]) });
  const employees = text.match(/\b(1-10|11-50|51-200|201-500|500\+)\b/);
  if (employees && /employee|people|staff|team/i.test(text)) facts.push({ fieldKey: 'employeeRange', value: employees[1] });
  const industry = text.match(/\b(?:industry is|we(?:'re| are) in(?: the)?)\s+([a-z][a-z0-9 &/-]{2,60})/i);
  if (industry) facts.push({ fieldKey: 'industry', value: industry[1].trim().replace(/\.$/, '') });
  return facts;
}

export function nextMissingField(state: DiscoverySessionState, known: Set<string>): DiscoveryFieldKey | undefined {
  return DISCOVERY_FIELD_KEYS.find((field) => !known.has(field) && !state.askedFields.includes(field));
}

export function selectGuestSummary(knownFields: Record<string, unknown>, selectedFields: string[]) {
  const allow = new Set<string>(DISCOVERY_FIELD_KEYS);
  const copied: Record<string, unknown> = {};
  for (const field of selectedFields) {
    if (!allow.has(field)) continue;
    if (knownFields[field] === undefined) continue;
    copied[field] = knownFields[field];
  }
  return copied;
}

export function valuesConflict(current: unknown, proposed: unknown) {
  if (current === undefined || current === null || current === '') return false;
  return JSON.stringify(current) !== JSON.stringify(proposed);
}

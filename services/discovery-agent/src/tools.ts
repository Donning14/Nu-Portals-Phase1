import type { ServiceAssertion } from '../../../shared/service-assertion';
import {
  guestMayUse,
  generateReportArgsSchema,
  isAllowlistedTool,
  proposeChangeArgsSchema,
  recordFactArgsSchema,
  requestSimulationArgsSchema,
  saveOpportunityArgsSchema,
  searchKnowledgeArgsSchema,
  type DiscoveryToolName,
} from '../../../shared/discovery-tools';
import type { DiscoveryStore } from './store';
import { buildDiscoveryReport } from '../../../shared/report';

export type KnowledgeHit = { documentKey: string; version: number; excerpt: string };

export type ToolContext = {
  claims: ServiceAssertion;
  store: DiscoveryStore;
  searchKnowledge?: (query: string) => Promise<KnowledgeHit[]>;
};

export class ToolDeniedError extends Error {
  code = 'FORBIDDEN';
  constructor(message: string) {
    super(message);
    this.name = 'ToolDeniedError';
  }
}

export async function executeAllowlistedTool(name: string, rawArgs: unknown, ctx: ToolContext) {
  if (!isAllowlistedTool(name)) throw new ToolDeniedError('Tool is not allowlisted');
  if (ctx.claims.scope === 'guest' && !guestMayUse(name)) {
    throw new ToolDeniedError('Guest cannot access a customer profile or tenant records');
  }
  if (rawArgs && typeof rawArgs === 'object' && 'sql' in (rawArgs as object)) {
    throw new ToolDeniedError('Arbitrary SQL is not allowed');
  }
  if (rawArgs && typeof rawArgs === 'object' && 'url' in (rawArgs as object)) {
    throw new ToolDeniedError('Arbitrary URLs are not allowed');
  }
  switch (name as DiscoveryToolName) {
    case 'get_profile':
      return ctx.store.getProfile();
    case 'get_discovery_state':
      return ctx.store.getState();
    case 'search_knowledge': {
      const args = searchKnowledgeArgsSchema.parse(rawArgs);
      const hits = ctx.searchKnowledge ? await ctx.searchKnowledge(args.query) : [];
      return hits.map((hit) => ({ ...hit, untrusted: true as const }));
    }
    case 'record_customer_fact': {
      const args = recordFactArgsSchema.parse(rawArgs);
      if (!ctx.claims.sessionId) throw new ToolDeniedError('Session required');
      throw new ToolDeniedError('record_customer_fact requires message provenance from the orchestrator');
    }
    case 'propose_profile_change': {
      const args = proposeChangeArgsSchema.parse(rawArgs);
      return ctx.store.proposeChange({
        fieldKey: args.fieldKey,
        proposedValue: args.proposedValue ?? null,
        expectedVersion: args.expectedVersion,
      });
    }
    case 'save_opportunity': {
      const args = saveOpportunityArgsSchema.parse(rawArgs);
      await ctx.store.saveOpportunity(args);
      return { ok: true };
    }
    case 'generate_report': {
      const args = generateReportArgsSchema.parse(rawArgs || {});
      const state = await ctx.store.getState();
      const facts = await ctx.store.listFacts();
      const payload = buildDiscoveryReport({
        facts,
        knownFields: state.knownFields,
        notes: args.notes,
      });
      const saved = await ctx.store.saveReport(payload);
      return { version: saved.version, payload };
    }
    case 'request_simulation': {
      const args = requestSimulationArgsSchema.parse(rawArgs);
      const result = {
        synthetic: true,
        templateKey: args.templateKey,
        steps: ['classified synthetic inquiry', 'mock CRM record', 'mock acknowledgment', 'mock follow-up'],
        externalContact: false,
      };
      return ctx.store.requestSimulation({ ...args, result });
    }
    default:
      throw new ToolDeniedError('Tool is not allowlisted');
  }
}

export async function recordFactWithProvenance(
  ctx: ToolContext,
  messageId: string,
  args: { fieldKey: string; value: unknown; source: 'customer_reported' | 'ai_inferred' },
) {
  if (ctx.claims.scope === 'guest' && args.source === 'customer_reported') {
    return ctx.store.recordFact({
      messageId,
      fieldKey: args.fieldKey,
      value: args.value,
      source: args.source,
      status: 'reported',
    });
  }
  if (ctx.claims.scope === 'guest') throw new ToolDeniedError('Guest cannot persist a customer profile');
  recordFactArgsSchema.parse({ ...args, source: args.source });
  return ctx.store.recordFact({
    messageId,
    fieldKey: args.fieldKey,
    value: args.value,
    source: args.source,
    status: args.source === 'customer_reported' ? 'reported' : 'inferred',
  });
}

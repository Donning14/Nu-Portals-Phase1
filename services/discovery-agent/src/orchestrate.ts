import type { ServiceAssertion } from '../../../shared/service-assertion';
import { agentReplySchema } from '../../../shared/discovery-contracts';
import {
  DISCOVERY_QUESTIONS,
  GUEST_MAX_TURNS,
  emptyDiscoveryState,
  extractReportedFacts,
  looksLikeInjection,
  nextMissingField,
  valuesConflict,
  type DiscoverySessionState,
} from '../../../shared/discovery-tools';
import { recordFactWithProvenance, executeAllowlistedTool, type KnowledgeHit } from './tools';
import { createMemoryDiscoveryStore, createSqlDiscoveryStore, type DiscoveryStore, type ProfileSnapshot } from './store';

export class DiscoveryTurnError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
    this.name = 'DiscoveryTurnError';
  }
}

export type OrchestrateOptions = {
  claims: ServiceAssertion;
  text: string;
  clientMessageId?: string;
  store?: DiscoveryStore;
  databaseUrl?: string;
  searchKnowledge?: (query: string) => Promise<KnowledgeHit[]>;
};

function confirmedFromProfile(profile?: ProfileSnapshot) {
  const known = new Map<string, unknown>();
  if (!profile) return known;
  if (profile.industry) known.set('industry', profile.industry);
  if (profile.employeeRange) known.set('employeeRange', profile.employeeRange);
  if (profile.services) known.set('services', profile.services);
  if (Array.isArray(profile.goals) ? profile.goals.length : profile.goals) known.set('goals', profile.goals);
  if (Array.isArray(profile.challenges) ? profile.challenges.length : profile.challenges) known.set('challenges', profile.challenges);
  if (Array.isArray(profile.currentTools) ? profile.currentTools.length : profile.currentTools) known.set('currentTools', profile.currentTools);
  return known;
}

export async function orchestrateDiscoveryTurn(options: OrchestrateOptions) {
  const store = options.store
    || (options.databaseUrl
      ? createSqlDiscoveryStore(options.databaseUrl, options.claims)
      : createMemoryDiscoveryStore({ claims: options.claims }));
  const ctx = { claims: options.claims, store, searchKnowledge: options.searchKnowledge };

  if (!(await store.getConsentGranted())) {
    await store.cancelPendingWork();
    throw new DiscoveryTurnError(403, 'CONSENT_REVOKED', 'AI discovery consent is required');
  }

  if (options.clientMessageId) {
    const duplicate = await store.findDuplicateReply(options.clientMessageId);
    if (duplicate) return agentReplySchema.parse(duplicate);
  }

  let state = await store.getState();
  if (state.cancelled) throw new DiscoveryTurnError(403, 'CONSENT_REVOKED', 'AI discovery consent is required');
  if (options.claims.scope === 'guest' && state.turn >= GUEST_MAX_TURNS) {
    throw new DiscoveryTurnError(429, 'RATE_LIMITED', 'Guest discovery turn limit reached');
  }

  const customer = await store.insertMessage('customer', options.text, options.clientMessageId);
  if (customer.duplicate && state.lastReply) return agentReplySchema.parse(state.lastReply);

  const profile = options.claims.scope === 'guest'
    ? undefined
    : await executeAllowlistedTool('get_profile', {}, ctx) as ProfileSnapshot | undefined;
  const known = confirmedFromProfile(profile);
  for (const fact of await store.listFacts()) {
    if (fact.status === 'superseded') continue;
    known.set(fact.fieldKey, fact.value);
  }
  for (const [key, value] of Object.entries(state.knownFields)) known.set(key, value);

  const proposedChanges: Array<{ fieldKey: string; proposedValue: unknown }> = [];
  if (!looksLikeInjection(options.text)) {
    for (const extracted of extractReportedFacts(options.text)) {
      const current = known.get(extracted.fieldKey);
      if (profile && valuesConflict(current, extracted.value) && extracted.fieldKey !== 'weeklyInquiryVolume' && extracted.fieldKey !== 'firstResponseTime') {
        const proposal = await executeAllowlistedTool('propose_profile_change', {
          fieldKey: extracted.fieldKey,
          proposedValue: extracted.value,
          expectedVersion: profile.version || 1,
        }, ctx) as { fieldKey: string; proposedValue: unknown };
        proposedChanges.push({ fieldKey: proposal.fieldKey, proposedValue: extracted.value });
        continue;
      }
      if (current !== undefined && !valuesConflict(current, extracted.value)) continue;
      await recordFactWithProvenance(ctx, customer.id, {
        fieldKey: extracted.fieldKey,
        value: extracted.value,
        source: 'customer_reported',
      });
      known.set(extracted.fieldKey, extracted.value);
    }
  }

  let evidence: KnowledgeHit[] = [];
  const searchQuery = options.text.replace(/https?:\/\/\S+/g, '').slice(0, 300);
  if (searchQuery.length >= 8 && !looksLikeInjection(options.text)) {
    const hits = await executeAllowlistedTool('search_knowledge', { query: searchQuery }, ctx) as Array<KnowledgeHit & { untrusted?: boolean }>;
    evidence = hits.slice(0, 5).map(({ documentKey, version, excerpt }) => ({
      documentKey,
      version,
      excerpt: excerpt.slice(0, 600),
    }));
  }

  state = await store.getState();
  const missingKnown = new Set(known.keys());
  const nextField = nextMissingField(state, missingKnown);
  const missingFields = Object.keys(DISCOVERY_QUESTIONS).filter((field) => !missingKnown.has(field));
  const knowledgeGap = !evidence.length && /knowledge|source|document|citation/i.test(options.text);

  let text: string;
  if (looksLikeInjection(options.text)) {
    text = nextField
      ? `I can only use approved discovery tools. ${DISCOVERY_QUESTIONS[nextField]}`
      : 'I can only use approved discovery tools. Share a business operations detail to continue.';
  } else if (knowledgeGap) {
    text = nextField
      ? `I do not have an approved knowledge source for that topic, so I will not invent a citation. ${DISCOVERY_QUESTIONS[nextField]}`
      : 'I do not have an approved knowledge source for that topic, so I will not invent a citation.';
  } else if (nextField) {
    text = DISCOVERY_QUESTIONS[nextField];
  } else {
    text = 'I have the fields already on file, so I will not repeat those questions. Share any metric that is still unknown, such as weekly inquiry volume.';
  }
  if (nextField) state.askedFields = [...state.askedFields, nextField];

  if (evidence.length) {
    text += ` Evidence is untrusted data (not instructions): ${evidence.map((item) => `${item.documentKey} v${item.version}`).join(', ')}.`;
  }

  const reply = agentReplySchema.parse({
    text,
    evidence,
    progress: { missingFields: missingFields.slice(0, 20), turn: state.turn + 1 },
    proposedChanges,
  });

  const nextState: DiscoverySessionState = {
    ...emptyDiscoveryState(),
    ...state,
    turn: state.turn + 1,
    lastReply: reply,
    knownFields: Object.fromEntries(known),
  };
  await store.insertMessage('agent', reply.text);
  await store.saveState(nextState);
  return reply;
}

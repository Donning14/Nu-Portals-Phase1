import { neon } from '@neondatabase/serverless';
import { emptyDiscoveryState, discoveryStateSchema, type DiscoverySessionState } from '../../../shared/discovery-tools';
import type { ServiceAssertion } from '../../../shared/service-assertion';

export type ProfileSnapshot = {
  organizationName: string | null;
  industry: string | null;
  employeeRange: string | null;
  services: string | null;
  goals: unknown;
  challenges: unknown;
  currentTools: unknown;
  aiMaturity: string | null;
  version: number;
};

export type StoredFact = {
  id: string;
  fieldKey: string;
  value: unknown;
  source: string;
  status: string;
  messageId: string;
};

export type StoredProposal = {
  id: string;
  fieldKey: string;
  proposedValue: unknown;
  expectedVersion: number;
  status: string;
};

export type DiscoveryStore = {
  getConsentGranted(): Promise<boolean>;
  getState(): Promise<DiscoverySessionState>;
  saveState(state: DiscoverySessionState): Promise<void>;
  cancelPendingWork(): Promise<void>;
  getProfile(): Promise<ProfileSnapshot | undefined>;
  insertMessage(role: 'customer' | 'agent', body: string, clientMessageId?: string): Promise<{ id: string; duplicate: boolean }>;
  findDuplicateReply(clientMessageId: string): Promise<DiscoverySessionState['lastReply'] | undefined>;
  recordFact(input: { messageId: string; fieldKey: string; value: unknown; source: 'customer_reported' | 'ai_inferred'; status: 'reported' | 'inferred' }): Promise<StoredFact>;
  listFacts(): Promise<StoredFact[]>;
  proposeChange(input: { fieldKey: string; proposedValue: unknown; expectedVersion: number }): Promise<StoredProposal>;
  listProposals(): Promise<StoredProposal[]>;
  saveOpportunity(payload: unknown): Promise<void>;
  saveReport(payload: unknown): Promise<{ version: number }>;
  requestSimulation(input: { templateKey: string; idempotencyKey: string; result: unknown }): Promise<{ duplicate: boolean }>;
};

type Sql = { query: (text: string, params?: unknown[]) => Promise<unknown> };

function rows<T>(result: unknown): T[] {
  const value = result as { rows?: T[] } | T[];
  return Array.isArray(value) ? value : value.rows || [];
}

export function createMemoryDiscoveryStore(options: {
  claims: ServiceAssertion;
  consentGranted?: boolean;
  profile?: ProfileSnapshot;
  initialState?: DiscoverySessionState;
} ): DiscoveryStore & {
  facts: StoredFact[];
  proposals: StoredProposal[];
  messages: Array<{ id: string; role: string; body: string; clientMessageId?: string }>;
  cancelled: boolean;
} {
  let state = options.initialState || emptyDiscoveryState();
  let consentGranted = options.consentGranted ?? options.claims.scope === 'guest';
  let cancelled = false;
  const facts: StoredFact[] = [];
  const proposals: StoredProposal[] = [];
  const messages: Array<{ id: string; role: string; body: string; clientMessageId?: string }> = [];
  const opportunities: unknown[] = [];
  const reports: unknown[] = [];
  const simulations = new Map<string, unknown>();

  const store: DiscoveryStore & { facts: StoredFact[]; proposals: StoredProposal[]; messages: typeof messages; cancelled: boolean } = {
    facts,
    proposals,
    messages,
    get cancelled() { return cancelled; },
    async getConsentGranted() {
      return options.claims.scope === 'guest' ? true : consentGranted && !cancelled;
    },
    async getState() {
      return { ...state, askedFields: [...state.askedFields], knownFields: { ...state.knownFields } };
    },
    async saveState(next) {
      state = discoveryStateSchema.parse(next);
    },
    async cancelPendingWork() {
      cancelled = true;
      consentGranted = false;
      state = { ...state, cancelled: true };
      for (const proposal of proposals) {
        if (proposal.status === 'pending') proposal.status = 'stale';
      }
    },
    async getProfile() {
      if (options.claims.scope === 'guest') return undefined;
      return options.profile;
    },
    async insertMessage(role, body, clientMessageId) {
      if (clientMessageId) {
        const existing = messages.find((row) => row.clientMessageId === clientMessageId);
        if (existing) return { id: existing.id, duplicate: true };
      }
      const row = { id: crypto.randomUUID(), role, body, clientMessageId };
      messages.push(row);
      return { id: row.id, duplicate: false };
    },
    async findDuplicateReply(clientMessageId) {
      const existing = messages.find((row) => row.clientMessageId === clientMessageId);
      if (!existing) return undefined;
      return state.lastReply;
    },
    async recordFact(input) {
      if (options.claims.scope === 'guest') {
        state.knownFields[input.fieldKey] = input.value;
        const fact: StoredFact = { id: crypto.randomUUID(), ...input };
        return fact;
      }
      const fact: StoredFact = { id: crypto.randomUUID(), ...input };
      facts.push(fact);
      state.knownFields[input.fieldKey] = input.value;
      return fact;
    },
    async listFacts() {
      return [...facts];
    },
    async proposeChange(input) {
      const proposal: StoredProposal = { id: crypto.randomUUID(), status: 'pending', ...input };
      proposals.push(proposal);
      return proposal;
    },
    async listProposals() {
      return [...proposals];
    },
    async saveOpportunity(payload) {
      if (options.claims.scope === 'guest') throw new Error('FORBIDDEN');
      opportunities.push(payload);
    },
    async saveReport(payload) {
      if (options.claims.scope === 'guest') throw new Error('FORBIDDEN');
      reports.push(payload);
      return { version: reports.length };
    },
    async requestSimulation(input) {
      if (simulations.has(input.idempotencyKey)) return { duplicate: true };
      simulations.set(input.idempotencyKey, input);
      return { duplicate: false };
    },
  };
  return store;
}

export function createSqlDiscoveryStore(databaseUrl: string, claims: ServiceAssertion): DiscoveryStore {
  const client = neon(databaseUrl);
  const sql: Sql = { query: (text, params) => client.query(text, params) };
  const orgId = claims.organizationId;
  const sessionId = claims.sessionId;

  return {
    async getConsentGranted() {
      if (claims.scope === 'guest' || !orgId || !claims.userId) return true;
      const found = rows<{ granted: boolean }>(await sql.query(
        `SELECT granted FROM ai_consent_events
         WHERE organization_id = $1 AND user_id = $2
         ORDER BY created_at DESC LIMIT 1`,
        [orgId, claims.userId],
      ));
      return Boolean(found[0]?.granted);
    },
    async getState() {
      if (claims.scope === 'guest') {
        const found = rows<{ state: unknown }>(await sql.query('SELECT state FROM guest_discovery_sessions WHERE id = $1', [sessionId]));
        return discoveryStateSchema.catch(emptyDiscoveryState()).parse(found[0]?.state || emptyDiscoveryState());
      }
      const found = rows<{ state: unknown }>(await sql.query(
        'SELECT state FROM discovery_sessions WHERE id = $1 AND organization_id = $2',
        [sessionId, orgId],
      ));
      return discoveryStateSchema.catch(emptyDiscoveryState()).parse(found[0]?.state || emptyDiscoveryState());
    },
    async saveState(state) {
      const payload = JSON.stringify(discoveryStateSchema.parse(state));
      if (claims.scope === 'guest') {
        await sql.query('UPDATE guest_discovery_sessions SET state = $2::jsonb, updated_at = now() WHERE id = $1', [sessionId, payload]);
        return;
      }
      await sql.query(
        'UPDATE discovery_sessions SET state = $3::jsonb, updated_at = now() WHERE id = $1 AND organization_id = $2',
        [sessionId, orgId, payload],
      );
    },
    async cancelPendingWork() {
      if (claims.scope === 'guest') {
        await sql.query(`UPDATE guest_discovery_sessions SET status = 'cancelled', state = jsonb_set(COALESCE(state, '{}'::jsonb), '{cancelled}', 'true'::jsonb), updated_at = now() WHERE id = $1`, [sessionId]);
        return;
      }
      await sql.query(
        `UPDATE discovery_sessions SET status = 'cancelled', state = jsonb_set(COALESCE(state, '{}'::jsonb), '{cancelled}', 'true'::jsonb), updated_at = now() WHERE id = $1 AND organization_id = $2`,
        [sessionId, orgId],
      );
      await sql.query(
        `UPDATE profile_change_proposals SET status = 'stale' WHERE session_id = $1 AND organization_id = $2 AND status = 'pending'`,
        [sessionId, orgId],
      );
    },
    async getProfile() {
      if (claims.scope === 'guest' || !orgId) return undefined;
      const found = rows<ProfileSnapshot>(await sql.query(
        `SELECT o.name AS "organizationName", o.industry, p.employee_range AS "employeeRange", p.services,
                p.goals, p.challenges, p.current_tools AS "currentTools", p.ai_maturity AS "aiMaturity", COALESCE(p.version, 1) AS version
         FROM organizations o
         LEFT JOIN business_profiles p ON p.organization_id = o.id
         WHERE o.id = $1`,
        [orgId],
      ));
      return found[0];
    },
    async insertMessage(role, body, clientMessageId) {
      if (claims.scope === 'guest') {
        if (clientMessageId) {
          const existing = rows<{ id: string }>(await sql.query(
            'SELECT id FROM guest_discovery_messages WHERE session_id = $1 AND client_message_id = $2',
            [sessionId, clientMessageId],
          ));
          if (existing[0]) return { id: existing[0].id, duplicate: true };
        }
        const inserted = rows<{ id: string }>(await sql.query(
          'INSERT INTO guest_discovery_messages(session_id, role, body, client_message_id) VALUES ($1,$2,$3,$4) RETURNING id',
          [sessionId, role, body, clientMessageId || null],
        ));
        return { id: inserted[0].id, duplicate: false };
      }
      if (clientMessageId) {
        const existing = rows<{ id: string }>(await sql.query(
          'SELECT id FROM discovery_messages WHERE session_id = $1 AND client_message_id = $2',
          [sessionId, clientMessageId],
        ));
        if (existing[0]) return { id: existing[0].id, duplicate: true };
      }
      const inserted = rows<{ id: string }>(await sql.query(
        `INSERT INTO discovery_messages(organization_id, session_id, role, body, client_message_id)
         VALUES ($1,$2,$3,$4,$5) RETURNING id`,
        [orgId, sessionId, role, body, clientMessageId || null],
      ));
      return { id: inserted[0].id, duplicate: false };
    },
    async findDuplicateReply(clientMessageId) {
      const state = await this.getState();
      if (claims.scope === 'guest') {
        const existing = rows<{ id: string }>(await sql.query(
          'SELECT id FROM guest_discovery_messages WHERE session_id = $1 AND client_message_id = $2',
          [sessionId, clientMessageId],
        ));
        return existing[0] ? state.lastReply : undefined;
      }
      const existing = rows<{ id: string }>(await sql.query(
        'SELECT id FROM discovery_messages WHERE session_id = $1 AND client_message_id = $2',
        [sessionId, clientMessageId],
      ));
      return existing[0] ? state.lastReply : undefined;
    },
    async recordFact(input) {
      if (claims.scope === 'guest' || !orgId) {
        const state = await this.getState();
        state.knownFields[input.fieldKey] = input.value;
        await this.saveState(state);
        return { id: crypto.randomUUID(), messageId: input.messageId, fieldKey: input.fieldKey, value: input.value, source: input.source, status: input.status };
      }
      const inserted = rows<{ id: string }>(await sql.query(
        `INSERT INTO business_profile_facts(organization_id, session_id, message_id, field_key, value, source, status)
         VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7) RETURNING id`,
        [orgId, sessionId, input.messageId, input.fieldKey, JSON.stringify(input.value), input.source, input.status],
      ));
      return { id: inserted[0].id, messageId: input.messageId, fieldKey: input.fieldKey, value: input.value, source: input.source, status: input.status };
    },
    async listFacts() {
      if (claims.scope === 'guest' || !orgId) return [];
      return rows<StoredFact>(await sql.query(
        `SELECT id, field_key AS "fieldKey", value, source, status, message_id AS "messageId"
         FROM business_profile_facts WHERE organization_id = $1 AND session_id = $2 ORDER BY created_at`,
        [orgId, sessionId],
      ));
    },
    async proposeChange(input) {
      if (!orgId) throw new Error('FORBIDDEN');
      const inserted = rows<{ id: string }>(await sql.query(
        `INSERT INTO profile_change_proposals(organization_id, session_id, field_key, proposed_value, expected_version, status)
         VALUES ($1,$2,$3,$4::jsonb,$5,'pending') RETURNING id`,
        [orgId, sessionId, input.fieldKey, JSON.stringify(input.proposedValue), input.expectedVersion],
      ));
      return { id: inserted[0].id, status: 'pending', ...input };
    },
    async listProposals() {
      if (!orgId) return [];
      return rows<StoredProposal>(await sql.query(
        `SELECT id, field_key AS "fieldKey", proposed_value AS "proposedValue", expected_version AS "expectedVersion", status
         FROM profile_change_proposals WHERE organization_id = $1 AND session_id = $2`,
        [orgId, sessionId],
      ));
    },
    async saveOpportunity(payload) {
      if (!orgId) throw new Error('FORBIDDEN');
      await sql.query(
        'INSERT INTO discovery_opportunities(organization_id, session_id, payload) VALUES ($1,$2,$3::jsonb)',
        [orgId, sessionId, JSON.stringify(payload)],
      );
    },
    async saveReport(payload) {
      if (!orgId) throw new Error('FORBIDDEN');
      const inserted = rows<{ version: number }>(await sql.query(
        `INSERT INTO discovery_reports(organization_id, session_id, version, payload)
         VALUES ($1, $2, (SELECT COALESCE(MAX(version), 0) + 1 FROM discovery_reports WHERE session_id = $2), $3::jsonb)
         RETURNING version`,
        [orgId, sessionId, JSON.stringify(payload)],
      ));
      return { version: inserted[0]?.version || 1 };
    },
    async requestSimulation(input) {
      if (claims.scope === 'guest') {
        const state = await this.getState();
        const key = `simulation:${input.idempotencyKey}`;
        if (state.knownFields[key]) return { duplicate: true };
        state.knownFields[key] = input.result;
        await this.saveState(state);
        return { duplicate: false };
      }
      try {
        await sql.query(
          `INSERT INTO simulation_runs(organization_id, session_id, template_key, status, result, idempotency_key)
           VALUES ($1,$2,$3,'completed',$4::jsonb,$5)`,
          [orgId, sessionId, input.templateKey, JSON.stringify(input.result), input.idempotencyKey],
        );
        return { duplicate: false };
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        if (/unique|duplicate/i.test(message)) return { duplicate: true };
        throw error;
      }
    },
  };
}

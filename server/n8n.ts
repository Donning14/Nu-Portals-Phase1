import {
  N8N_CONSULTATION_EVENT,
  N8N_DEMO_EVENT,
  N8N_TIMEOUT_MS,
  minimizeConsultationPayload,
  redactN8nLog,
  runSyntheticDemo,
  signN8nRequest,
} from '../shared/n8n';

export { composeDiscoveryMessage } from './n8n-message';

export type N8nEnv = {
  N8N_WEBHOOK_URL?: string;
  N8N_DEMO_WEBHOOK_URL?: string;
  N8N_CONSULTATION_WEBHOOK_URL?: string;
  N8N_WEBHOOK_SECRET?: string;
  APP_ENV?: string;
};

export type OutboxRow = {
  id: string;
  topic: string;
  idempotencyKey: string;
  status: string;
  attempts: number;
};

export type OutboxStore = {
  insert(input: {
    organizationId: string | null;
    topic: string;
    payload: unknown;
    idempotencyKey: string;
  }): Promise<{ inserted: boolean; row: OutboxRow }>;
  mark(id: string, status: 'sent' | 'failed', error?: string): Promise<void>;
};

export function createMemoryOutboxStore(): OutboxStore & { rows: OutboxRow[]; dispatches: number } {
  const rows: OutboxRow[] = [];
  const store: OutboxStore & { rows: OutboxRow[]; dispatches: number } = {
    rows,
    dispatches: 0,
    async insert(input) {
      const existing = rows.find((row) => row.idempotencyKey === input.idempotencyKey);
      if (existing) return { inserted: false, row: existing };
      const row: OutboxRow = {
        id: crypto.randomUUID(),
        topic: input.topic,
        idempotencyKey: input.idempotencyKey,
        status: 'pending',
        attempts: 0,
      };
      rows.push(row);
      return { inserted: true, row };
    },
    async mark(id, status) {
      const row = rows.find((item) => item.id === id);
      if (!row) return;
      row.status = status;
      row.attempts += 1;
      if (status === 'sent') store.dispatches += 1;
    },
  };
  return store;
}

type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Record<string, unknown>[]>;

export function createSqlOutboxStore(sql: Sql): OutboxStore {
  return {
    async insert(input) {
      const inserted = await sql`
        INSERT INTO integration_outbox(organization_id, topic, payload, idempotency_key, status)
        VALUES(${input.organizationId}, ${input.topic}, ${JSON.stringify(input.payload)}::jsonb, ${input.idempotencyKey}, 'pending')
        ON CONFLICT (idempotency_key) DO NOTHING
        RETURNING id, topic, idempotency_key AS "idempotencyKey", status, attempts
      `;
      if (inserted[0]) {
        return {
          inserted: true,
          row: {
            id: String(inserted[0].id),
            topic: String(inserted[0].topic),
            idempotencyKey: String(inserted[0].idempotencyKey),
            status: String(inserted[0].status),
            attempts: Number(inserted[0].attempts || 0),
          },
        };
      }
      const existing = await sql`
        SELECT id, topic, idempotency_key AS "idempotencyKey", status, attempts
        FROM integration_outbox WHERE idempotency_key=${input.idempotencyKey}
      `;
      return {
        inserted: false,
        row: {
          id: String(existing[0].id),
          topic: String(existing[0].topic),
          idempotencyKey: String(existing[0].idempotencyKey),
          status: String(existing[0].status),
          attempts: Number(existing[0].attempts || 0),
        },
      };
    },
    async mark(id, status, error) {
      await sql`
        UPDATE integration_outbox
        SET status=${status}, attempts=attempts+1, last_error=${error || null}, updated_at=now()
        WHERE id=${id}
      `;
    },
  };
}

export async function executeSyntheticDemo(input: { sessionId: string; inquiry?: string; templateKey?: string }) {
  const result = runSyntheticDemo(input);
  console.log(JSON.stringify(redactN8nLog({ event: N8N_DEMO_EVENT, sessionId: input.sessionId, synthetic: true, realSend: false })));
  return result;
}

export async function queueConsultation(input: {
  env: N8nEnv;
  outbox: OutboxStore;
  organizationId: string;
  sessionId: string;
  contactPreference: 'email' | 'phone';
  idempotencyKey: string;
  requestId: string;
  fetchImpl?: typeof fetch;
}) {
  const payload = minimizeConsultationPayload({
    organizationId: input.organizationId,
    sessionId: input.sessionId,
    contactPreference: input.contactPreference,
    requestId: input.requestId,
  });
  const queued = await input.outbox.insert({
    organizationId: input.organizationId,
    topic: N8N_CONSULTATION_EVENT,
    payload,
    idempotencyKey: input.idempotencyKey,
  });
  if (!queued.inserted) {
    console.log(JSON.stringify(redactN8nLog({ event: N8N_CONSULTATION_EVENT, duplicate: true, requestId: input.requestId })));
    return { duplicate: true, outboxId: queued.row.id, dispatched: false };
  }
  const url = (input.env.N8N_CONSULTATION_WEBHOOK_URL || '').trim();
  const secret = (input.env.N8N_WEBHOOK_SECRET || '').trim();
  if (!url || !secret) {
    console.log(JSON.stringify(redactN8nLog({ event: N8N_CONSULTATION_EVENT, queued: true, dispatched: false, requestId: input.requestId })));
    return { duplicate: false, outboxId: queued.row.id, dispatched: false };
  }
  try {
    const body = JSON.stringify(payload);
    const signed = await signN8nRequest(secret, {
      event: N8N_CONSULTATION_EVENT,
      body,
      idempotencyKey: input.idempotencyKey,
    });
    const fetchImpl = input.fetchImpl || fetch;
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: signed.headers,
      body,
      signal: AbortSignal.timeout(N8N_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`n8n consultation webhook ${response.status}`);
    await input.outbox.mark(queued.row.id, 'sent');
    console.log(JSON.stringify(redactN8nLog({ event: N8N_CONSULTATION_EVENT, dispatched: true, requestId: input.requestId })));
    return { duplicate: false, outboxId: queued.row.id, dispatched: true };
  } catch (error) {
    const message = error instanceof Error ? error.message : 'dispatch failed';
    await input.outbox.mark(queued.row.id, 'failed', message);
    return { duplicate: false, outboxId: queued.row.id, dispatched: false, error: 'CONSULTATION_DISPATCH_FAILED' };
  }
}

export async function notifyDemoWorkflow(env: N8nEnv, result: ReturnType<typeof runSyntheticDemo>, idempotencyKey: string, fetchImpl: typeof fetch = fetch) {
  const url = (env.N8N_DEMO_WEBHOOK_URL || env.N8N_WEBHOOK_URL || '').trim();
  const secret = (env.N8N_WEBHOOK_SECRET || '').trim();
  if (!url || !secret) return { notified: false };
  const body = JSON.stringify({ ...result, realSend: false, externalContact: false });
  const signed = await signN8nRequest(secret, { event: N8N_DEMO_EVENT, body, idempotencyKey });
  const response = await fetchImpl(url, {
    method: 'POST',
    headers: signed.headers,
    body,
    signal: AbortSignal.timeout(N8N_TIMEOUT_MS),
  });
  if (!response.ok) return { notified: false };
  return { notified: true };
}

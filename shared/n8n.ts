import { z } from 'zod';
import { webhookTimestampFresh } from './webhook';
import { timingSafeEqual } from './service-assertion';

export const N8N_DEMO_EVENT = 'discovery.demo.synthetic';
export const N8N_CONSULTATION_EVENT = 'discovery.consultation.requested';
export const N8N_TIMEOUT_MS = 12_000;

export const demoRequestSchema = z.object({
  templateKey: z.literal('synthetic-inquiry-followup').default('synthetic-inquiry-followup'),
  inquiry: z.string().trim().max(400).optional(),
  idempotencyKey: z.string().trim().min(8).max(80).optional(),
});

export const consultationRequestSchema = z.object({
  confirmation: z.literal(true),
  contactConsent: z.literal(true),
  contactPreference: z.enum(['email', 'phone']),
  idempotencyKey: z.string().trim().min(8).max(80),
});

export type SignedN8nHeaders = {
  'Content-Type': string;
  'X-Nu-Portals-Event': string;
  'X-Nu-Portals-Timestamp': string;
  'X-Nu-Portals-Nonce': string;
  'X-Nu-Portals-Idempotency-Key': string;
  'X-Nu-Portals-Signature': string;
};

export async function signN8nRequest(secret: string, input: {
  event: string;
  body: string;
  idempotencyKey: string;
  timestamp?: string;
  nonce?: string;
}) {
  if (!secret) throw new Error('N8N_WEBHOOK_SECRET is required');
  const timestamp = input.timestamp || Math.floor(Date.now() / 1000).toString();
  const nonce = input.nonce || crypto.randomUUID().replace(/-/g, '');
  const signature = `sha256=${await hmacHex(secret, canonicalN8nMessage(timestamp, nonce, input.idempotencyKey, input.body))}`;
  const headers: SignedN8nHeaders = {
    'Content-Type': 'application/json',
    'X-Nu-Portals-Event': input.event,
    'X-Nu-Portals-Timestamp': timestamp,
    'X-Nu-Portals-Nonce': nonce,
    'X-Nu-Portals-Idempotency-Key': input.idempotencyKey,
    'X-Nu-Portals-Signature': signature,
  };
  return { headers, timestamp, nonce };
}

export async function verifyN8nRequest(secret: string, headers: {
  timestamp?: string | null;
  nonce?: string | null;
  idempotencyKey?: string | null;
  signature?: string | null;
}, body: string, options: { now?: number; seenNonces?: Set<string> } = {}) {
  if (!secret) return { ok: false as const, code: 'N8N_NOT_CONFIGURED' };
  if (!webhookTimestampFresh(headers.timestamp, options.now)) {
    return { ok: false as const, code: 'N8N_REPLAY' };
  }
  const nonce = headers.nonce || '';
  const idempotencyKey = headers.idempotencyKey || '';
  if (!nonce || nonce.length < 16 || !idempotencyKey) {
    return { ok: false as const, code: 'N8N_INVALID' };
  }
  if (options.seenNonces) {
    if (options.seenNonces.has(nonce)) return { ok: false as const, code: 'N8N_REPLAY' };
    options.seenNonces.add(nonce);
  }
  const expected = `sha256=${await hmacHex(secret, canonicalN8nMessage(headers.timestamp || '', nonce, idempotencyKey, body))}`;
  const provided = headers.signature || '';
  if (!timingSafeEqual(provided, expected)) return { ok: false as const, code: 'N8N_INVALID' };
  return { ok: true as const };
}

export function canonicalN8nMessage(timestamp: string, nonce: string, idempotencyKey: string, body: string) {
  return `${timestamp}.${nonce}.${idempotencyKey}.${body}`;
}

export function runSyntheticDemo(input: { sessionId: string; inquiry?: string; templateKey?: string }) {
  return {
    synthetic: true,
    templateKey: input.templateKey || 'synthetic-inquiry-followup',
    sessionId: input.sessionId,
    classifiedAs: 'customer_inquiry',
    crm: { action: 'mock_record', recordId: `synth-${input.sessionId.slice(0, 8)}`, persisted: false },
    acknowledgment: { channel: 'none' as const, sent: false, mockBody: 'Thanks for your inquiry. A teammate will review this synthetic ticket.' },
    followUp: { channel: 'none' as const, sent: false, mockBody: 'Follow-up scheduled in the mock CRM only.' },
    externalContact: false,
    realSend: false,
  };
}

export function minimizeConsultationPayload(input: {
  organizationId: string;
  sessionId: string;
  contactPreference: string;
  requestId: string;
}) {
  return {
    organizationId: input.organizationId,
    sessionId: input.sessionId,
    contactPreference: input.contactPreference,
    requestId: input.requestId,
  };
}

export function redactN8nLog(fields: Record<string, unknown>) {
  const blocked = /email|phone|body|message|payload|secret|signature|authorization/i;
  const safe: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(fields)) {
    if (blocked.test(key)) continue;
    safe[key] = value;
  }
  return safe;
}

async function hmacHex(secret: string, message: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

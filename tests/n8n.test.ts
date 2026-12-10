import { describe, expect, it } from 'vitest';
import {
  consultationRequestSchema,
  redactN8nLog,
  runSyntheticDemo,
  signN8nRequest,
  verifyN8nRequest,
} from '../shared/n8n';
import { createMemoryOutboxStore, queueConsultation } from '../server/n8n';

const secret = 'n8n-test-secret';
const sessionId = '11111111-1111-4111-8111-111111111111';
const organizationId = '33333333-3333-4333-8333-333333333333';

describe('n8n request signing', () => {
  it('accepts a fresh signed request and rejects invalid or replayed ones', async () => {
    const body = JSON.stringify({ sessionId, synthetic: true, realSend: false });
    const signed = await signN8nRequest(secret, {
      event: 'discovery.demo.synthetic',
      body,
      idempotencyKey: 'demo-key-123456',
    });
    const seen = new Set<string>();
    const ok = await verifyN8nRequest(secret, {
      timestamp: signed.headers['X-Nu-Portals-Timestamp'],
      nonce: signed.headers['X-Nu-Portals-Nonce'],
      idempotencyKey: signed.headers['X-Nu-Portals-Idempotency-Key'],
      signature: signed.headers['X-Nu-Portals-Signature'],
    }, body, { seenNonces: seen });
    expect(ok.ok).toBe(true);

    const replay = await verifyN8nRequest(secret, {
      timestamp: signed.headers['X-Nu-Portals-Timestamp'],
      nonce: signed.headers['X-Nu-Portals-Nonce'],
      idempotencyKey: signed.headers['X-Nu-Portals-Idempotency-Key'],
      signature: signed.headers['X-Nu-Portals-Signature'],
    }, body, { seenNonces: seen });
    expect(replay.ok).toBe(false);
    if (!replay.ok) expect(replay.code).toBe('N8N_REPLAY');

    const bad = await verifyN8nRequest(secret, {
      timestamp: signed.headers['X-Nu-Portals-Timestamp'],
      nonce: signed.headers['X-Nu-Portals-Nonce'],
      idempotencyKey: signed.headers['X-Nu-Portals-Idempotency-Key'],
      signature: 'sha256=deadbeef',
    }, body);
    expect(bad.ok).toBe(false);

    const stale = await verifyN8nRequest(secret, {
      timestamp: Math.floor((Date.now() - 10 * 60 * 1000) / 1000).toString(),
      nonce: 'n'.repeat(16),
      idempotencyKey: 'stale-key-123456',
      signature: signed.headers['X-Nu-Portals-Signature'],
    }, body);
    expect(stale.ok).toBe(false);
  });
});

describe('synthetic demo', () => {
  it('never marks a real CRM write or external message', () => {
    const result = runSyntheticDemo({ sessionId, inquiry: 'Need a quote this week' });
    expect(result.synthetic).toBe(true);
    expect(result.realSend).toBe(false);
    expect(result.externalContact).toBe(false);
    expect(result.crm.persisted).toBe(false);
    expect(result.acknowledgment.sent).toBe(false);
    expect(result.followUp.sent).toBe(false);
    expect(JSON.stringify(redactN8nLog({ email: 'a@b.c', payload: result, sessionId }))).not.toMatch(/a@b\.c/);
  });
});

describe('consultation outbox', () => {
  it('does not accept a consultation without explicit confirmation', () => {
    expect(consultationRequestSchema.safeParse({
      confirmation: false,
      contactConsent: true,
      contactPreference: 'email',
      idempotencyKey: 'consult-1-12345678',
    }).success).toBe(false);
  });

  it('dispatches a consultation once for the same idempotency key', async () => {
    const outbox = createMemoryOutboxStore();
    let fetches = 0;
    const fetchImpl: typeof fetch = async () => {
      fetches += 1;
      return new Response('{}', { status: 200 });
    };
    const env = {
      N8N_CONSULTATION_WEBHOOK_URL: 'https://n8n.example/webhook/consultation',
      N8N_WEBHOOK_SECRET: secret,
    };
    const first = await queueConsultation({
      env,
      outbox,
      organizationId,
      sessionId,
      contactPreference: 'email',
      idempotencyKey: 'consult-dup-12345678',
      requestId: 'req-1',
      fetchImpl,
    });
    const second = await queueConsultation({
      env,
      outbox,
      organizationId,
      sessionId,
      contactPreference: 'email',
      idempotencyKey: 'consult-dup-12345678',
      requestId: 'req-2',
      fetchImpl,
    });
    expect(first.duplicate).toBe(false);
    expect(first.dispatched).toBe(true);
    expect(second.duplicate).toBe(true);
    expect(second.dispatched).toBe(false);
    expect(fetches).toBe(1);
    expect(outbox.rows).toHaveLength(1);
  });
});

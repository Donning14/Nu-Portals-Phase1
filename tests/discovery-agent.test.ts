import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { AssertionNonceStore, signServiceAssertion, verifyServiceAssertion, serviceAssertionSchema } from '../shared/service-assertion';
import { healthResponseSchema, invokeResponseSchema } from '../shared/discovery-contracts';
import { DISCOVERY_QUESTIONS } from '../shared/discovery-tools';
import { createDiscoveryAgentApp } from '../services/discovery-agent/src/app';
import { signAndInvokeDiscoveryAgent } from '../server/discovery-gateway';

const secret = 'test-discovery-assertion-secret';
const sessionId = '11111111-1111-4111-8111-111111111111';
const userId = '22222222-2222-4222-8222-222222222222';
const organizationId = '33333333-3333-4333-8333-333333333333';

describe('service assertions', () => {
  it('signs and verifies a short-lived tenant assertion', async () => {
    const token = await signServiceAssertion(secret, {
      scope: 'tenant',
      sessionId,
      requestId: 'req-tenant-1',
      permissions: ['discovery.use', 'discovery.read'],
      userId,
      organizationId,
    });
    const verified = await verifyServiceAssertion(secret, token, { nonceStore: new AssertionNonceStore() });
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.claims.aud).toBe('discovery-agent');
      expect(verified.claims.organizationId).toBe(organizationId);
    }
  });

  it('rejects guest assertions that include an organization', () => {
    const parsed = serviceAssertionSchema.safeParse({
      iss: 'nu-portals-gateway',
      aud: 'discovery-agent',
      iat: 1,
      exp: 61,
      nonce: 'n'.repeat(16),
      requestId: 'req-guest-bad',
      scope: 'guest',
      sessionId,
      organizationId,
      permissions: ['discovery.use'],
    });
    expect(parsed.success).toBe(false);
  });

  it('rejects expired and replayed assertions', async () => {
    const nonceStore = new AssertionNonceStore();
    const token = await signServiceAssertion(secret, {
      scope: 'guest',
      sessionId,
      requestId: 'req-guest-1',
      permissions: ['discovery.use'],
      now: Date.now() - 120_000,
    });
    const expired = await verifyServiceAssertion(secret, token, { nonceStore });
    expect(expired.ok).toBe(false);
    if (!expired.ok) expect(expired.code).toBe('ASSERTION_EXPIRED');

    const fresh = await signServiceAssertion(secret, {
      scope: 'guest',
      sessionId,
      requestId: 'req-guest-2',
      permissions: ['discovery.use'],
      nonce: 'replay-nonce-123456',
    });
    const first = await verifyServiceAssertion(secret, fresh, { nonceStore });
    const second = await verifyServiceAssertion(secret, fresh, { nonceStore });
    expect(first.ok).toBe(true);
    expect(second.ok).toBe(false);
    if (!second.ok) expect(second.code).toBe('ASSERTION_REPLAY');
  });
});

describe('discovery-agent local contracts', () => {
  it('serves health without secrets', async () => {
    const app = createDiscoveryAgentApp({ assertionSecret: secret });
    const response = await app.request('/health');
    const body = healthResponseSchema.parse(await response.json());
    expect(response.status).toBe(200);
    expect(body.service).toBe('discovery-agent');
    expect(JSON.stringify(body)).not.toMatch(/sk_live|OPENAI|password|assertion/i);
    const fromRailway = await app.request('/health', { headers: { Origin: 'https://healthcheck.railway.app' } });
    expect(fromRailway.status).toBe(200);
  });

  it('rejects browser Origin and missing assertions', async () => {
    const app = createDiscoveryAgentApp({ assertionSecret: secret });
    const browser = await app.request('/v1/invoke', { method: 'POST', headers: { Origin: 'https://evil.example' } });
    expect(browser.status).toBe(403);
    const missing = await app.request('/v1/invoke', { method: 'POST' });
    expect(missing.status).toBe(401);
  });

  it('invokes the guest contract without org access', async () => {
    const app = createDiscoveryAgentApp({ assertionSecret: secret, nonceStore: new AssertionNonceStore() });
    const assertion = await signServiceAssertion(secret, {
      scope: 'guest',
      sessionId,
      requestId: 'req-invoke-1',
      permissions: ['discovery.use', 'discovery.read'],
    });
    const response = await app.request('/v1/invoke', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Nu-Portals-Assertion': assertion,
        'X-Request-Id': 'req-invoke-1',
      },
      body: JSON.stringify({ text: 'How many inquiries arrive each week?' }),
    });
    expect(response.status).toBe(200);
    const body = invokeResponseSchema.parse(await response.json());
    expect(body.scope).toBe('guest');
    expect(body.reply.text).toBe(DISCOVERY_QUESTIONS.industry);
    expect(body.reply.progress.turn).toBe(1);
    expect(body.reply.evidence).toEqual([]);
  });
});

describe('gateway proxy contract', () => {
  it('maps a local agent invoke through the Cloudflare gateway helper', async () => {
    const app = createDiscoveryAgentApp({ assertionSecret: secret, nonceStore: new AssertionNonceStore() });
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = new Request(input, init);
      const url = new URL(request.url);
      return app.fetch(new Request(`http://localhost${url.pathname}`, request));
    }) as typeof fetch;
    try {
      const result = await signAndInvokeDiscoveryAgent(
        { DATABASE_URL: 'postgres://local', DISCOVERY_AGENT_URL: 'http://discovery-agent.internal', DISCOVERY_ASSERTION_SECRET: secret },
        {
          requestId: 'req-gw-1',
          scope: 'guest',
          sessionId,
          permissions: ['discovery.use'],
          text: 'Describe a synthetic inquiry workflow.',
        },
      );
      expect(result.ok).toBe(true);
      if (result.ok) expect(result.body.sessionId).toBe(sessionId);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe('no secrets in the browser surface', () => {
  it('does not expose assertion, database, or OpenAI secrets as VITE_ variables', () => {
    const example = readFileSync('.env.example', 'utf8');
    expect(example).toMatch(/^VITE_CLERK_PUBLISHABLE_KEY=/m);
    expect(example).not.toMatch(/^VITE_.*SECRET/m);
    expect(example).not.toMatch(/^VITE_DATABASE/m);
    expect(example).not.toMatch(/^VITE_OPENAI/m);
    expect(example).not.toMatch(/^VITE_DISCOVERY_ASSERTION/m);
    expect(example).not.toMatch(/^VITE_N8N/m);
    const simulation = readFileSync('app/routes/ai-simulation.tsx', 'utf8');
    expect(simulation).not.toMatch(/DISCOVERY_ASSERTION_SECRET|OPENAI_API_KEY|DATABASE_URL/);
  });
});

const stagingUrl = process.env.DISCOVERY_AGENT_STAGING_URL;

describe.skipIf(!stagingUrl)('discovery-agent staging contracts', () => {
  it('returns health from staging', async () => {
    const response = await fetch(`${stagingUrl}/health`);
    expect(response.status).toBe(200);
    const body = healthResponseSchema.parse(await response.json());
    expect(body.service).toBe('discovery-agent');
  });

  it('rejects an unsigned staging invoke', async () => {
    const response = await fetch(`${stagingUrl}/v1/invoke`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: 'unsigned' }),
    });
    expect(response.status).toBe(401);
  });
});

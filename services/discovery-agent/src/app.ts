import { Hono } from 'hono';
import { neon } from '@neondatabase/serverless';
import { AssertionNonceStore, verifyServiceAssertion, type ServiceAssertion } from '../../../shared/service-assertion';
import {
  apiErrorSchema,
  healthResponseSchema,
  invokeRequestSchema,
  invokeResponseSchema,
  sessionStateSchema,
} from '../../../shared/discovery-contracts';
import { orchestrateDiscoveryTurn, DiscoveryTurnError } from './orchestrate';
import { createMemoryDiscoveryStore, createSqlDiscoveryStore, type DiscoveryStore } from './store';
import type { KnowledgeHit } from './tools';
import type { ProfileSnapshot } from './store';

type Sql = { query: (text: string, params?: unknown[]) => Promise<unknown> };

function rows<T>(result: unknown): T[] {
  const value = result as { rows?: T[] } | T[];
  return Array.isArray(value) ? value : value.rows || [];
}

export function createDiscoveryAgentApp(options: {
  assertionSecret: string;
  databaseUrl?: string;
  nonceStore?: AssertionNonceStore;
  now?: () => number;
  store?: DiscoveryStore;
  searchKnowledge?: (query: string) => Promise<KnowledgeHit[]>;
  profile?: ProfileSnapshot;
  consentGranted?: boolean;
}) {
  const app = new Hono();
  const nonceStore = options.nonceStore || new AssertionNonceStore();
  const memories = new Map<string, DiscoveryStore>();

  const fail = (requestId: string, status: number, code: string, message: string) => {
    const body = apiErrorSchema.parse({ code, message, requestId });
    return Response.json(body, { status });
  };

  function storeFor(claims: ServiceAssertion) {
    if (options.store) return options.store;
    if (options.databaseUrl) return createSqlDiscoveryStore(options.databaseUrl, claims);
    const key = `${claims.scope}:${claims.sessionId}`;
    const existing = memories.get(key);
    if (existing) return existing;
    const created = createMemoryDiscoveryStore({
      claims,
      profile: options.profile,
      consentGranted: options.consentGranted,
    });
    memories.set(key, created);
    return created;
  }

  app.use('*', async (c, next) => {
    const path = new URL(c.req.url).pathname;
    if (path === '/health' || path === '/ready') {
      await next();
      return;
    }
    if (c.req.header('origin')) {
      return fail(c.req.header('x-request-id') || crypto.randomUUID(), 403, 'BROWSER_FORBIDDEN', 'Browser access to the discovery agent is not allowed');
    }
    await next();
  });

  app.get('/health', (c) => {
    const requestId = c.req.header('x-request-id') || crypto.randomUUID();
    return c.json(healthResponseSchema.parse({
      status: 'ok',
      service: 'discovery-agent',
      requestId,
      database: options.databaseUrl ? 'ok' : 'unconfigured',
    }));
  });

  app.get('/ready', async (c) => {
    const requestId = c.req.header('x-request-id') || crypto.randomUUID();
    if (!options.databaseUrl) {
      return c.json(healthResponseSchema.parse({
        status: 'ok',
        service: 'discovery-agent',
        requestId,
        database: 'unconfigured',
      }));
    }
    try {
      const sql = neon(options.databaseUrl);
      await sql.query('SELECT 1');
      return c.json(healthResponseSchema.parse({
        status: 'ok',
        service: 'discovery-agent',
        requestId,
        database: 'ok',
      }));
    } catch {
      return fail(requestId, 503, 'DATABASE_UNAVAILABLE', 'Discovery database is unavailable');
    }
  });

  app.get('/v1/session', async (c) => {
    const requestId = c.req.header('x-request-id') || crypto.randomUUID();
    const verified = await authorize(c.req.header('x-nu-portals-assertion'), requestId);
    if (!verified.ok) return fail(requestId, verified.status, verified.code, verified.message);
    if (!verified.claims.permissions.includes('discovery.read') && !verified.claims.permissions.includes('discovery.use')) {
      return fail(requestId, 403, 'FORBIDDEN', 'Discovery read is not permitted');
    }
    const sql = options.databaseUrl ? { query: (text, params) => neon(options.databaseUrl as string).query(text, params) } satisfies Sql : undefined;
    const session = await recheckSession(verified.claims, sql);
    if (!session.ok) return fail(requestId, session.status, session.code, session.message);
    return c.json(sessionStateSchema.parse({
      sessionId: verified.claims.sessionId,
      status: session.statusName,
      scope: verified.claims.scope,
      organizationId: verified.claims.organizationId || null,
      requestId,
    }));
  });

  app.post('/v1/invoke', async (c) => {
    const requestId = c.req.header('x-request-id') || crypto.randomUUID();
    const verified = await authorize(c.req.header('x-nu-portals-assertion'), requestId);
    if (!verified.ok) return fail(requestId, verified.status, verified.code, verified.message);
    if (!verified.claims.permissions.includes('discovery.use')) {
      return fail(requestId, 403, 'FORBIDDEN', 'Discovery use is not permitted');
    }
    const parsed = invokeRequestSchema.safeParse(await c.req.json().catch(() => null));
    if (!parsed.success) return fail(requestId, 400, 'VALIDATION_ERROR', 'Invalid discovery message');
    const sql = options.databaseUrl ? { query: (text, params) => neon(options.databaseUrl as string).query(text, params) } satisfies Sql : undefined;
    const session = await recheckSession(verified.claims, sql);
    if (!session.ok) return fail(requestId, session.status, session.code, session.message);
    logAgent({ requestId, path: '/v1/invoke', scope: verified.claims.scope, sessionId: verified.claims.sessionId });
    try {
      const reply = await orchestrateDiscoveryTurn({
        claims: verified.claims,
        text: parsed.data.text,
        clientMessageId: parsed.data.clientMessageId,
        store: storeFor(verified.claims),
        searchKnowledge: options.searchKnowledge,
      });
      return c.json(invokeResponseSchema.parse({
        sessionId: verified.claims.sessionId,
        scope: verified.claims.scope,
        reply,
        requestId,
      }));
    } catch (error) {
      if (error instanceof DiscoveryTurnError) return fail(requestId, error.status, error.code, error.message);
      logAgent({ requestId, path: '/v1/invoke', scope: verified.claims.scope, sessionId: verified.claims.sessionId });
      return fail(requestId, 503, 'DISCOVERY_UNAVAILABLE', 'Discovery agent is unavailable');
    }
  });

  async function authorize(token: string | undefined, requestId: string) {
    const verified = await verifyServiceAssertion(options.assertionSecret, token, {
      now: options.now?.(),
      nonceStore,
    });
    if (!verified.ok) return { ok: false as const, status: 401, code: verified.code, message: verified.message };
    return { ok: true as const, claims: verified.claims, requestId };
  }

  return app;
}

async function recheckSession(claims: ServiceAssertion, sql?: Sql): Promise<
  { ok: true; statusName: string } | { ok: false; status: number; code: string; message: string }
> {
  if (claims.scope === 'guest' && claims.organizationId) {
    return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Guest cannot access a tenant' };
  }
  if (!sql) return { ok: true, statusName: 'active' };
  if (claims.scope === 'guest') {
    const found = rows<{ status: string; expires_at: string }>(await sql.query(
      'SELECT status, expires_at FROM guest_discovery_sessions WHERE id = $1',
      [claims.sessionId],
    ));
    const row = found[0];
    if (!row) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Resource is not available' };
    if (row.status !== 'active' || new Date(row.expires_at).getTime() <= Date.now()) {
      return { ok: false, status: 401, code: 'GUEST_EXPIRED', message: 'Guest session is not available' };
    }
    return { ok: true, statusName: row.status };
  }
  const found = rows<{ status: string; organization_id: string; user_id: string }>(await sql.query(
    `SELECT status, organization_id, user_id FROM discovery_sessions WHERE id = $1 AND organization_id = $2`,
    [claims.sessionId, claims.organizationId],
  ));
  const row = found[0];
  if (!row || row.user_id !== claims.userId) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: 'Resource is not available' };
  }
  if (row.status !== 'active') return { ok: false, status: 409, code: 'SESSION_INACTIVE', message: 'Discovery session is not active' };
  return { ok: true, statusName: row.status };
}

function logAgent(fields: { requestId: string; path: string; scope: string; sessionId: string }) {
  console.log(JSON.stringify({ ...fields, service: 'discovery-agent' }));
}

export { createDiscoveryAgentApp as appFactory };

import { canAccessTenantResource } from '../shared/authorization';
import { DISCOVERY_AGENT_TIMEOUT_MS, GUEST_SESSION_TTL_MS, invokeResponseSchema, sessionStateSchema } from '../shared/discovery-contracts';
import { signServiceAssertion } from '../shared/service-assertion';
import { loadMembership } from './authorization';

type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Record<string, unknown>[]>;

export type DiscoveryGatewayEnv = {
  DATABASE_URL: string;
  DISCOVERY_AGENT_URL?: string;
  DISCOVERY_ASSERTION_SECRET?: string;
  DISCOVERY_AGENT_TIMEOUT_MS?: string;
};

export async function latestAiConsentGranted(sql: Sql, organizationId: string, userId: string) {
  const rows = await sql`
    SELECT granted FROM ai_consent_events
    WHERE organization_id = ${organizationId} AND user_id = ${userId}
    ORDER BY created_at DESC
    LIMIT 1
  `;
  return Boolean(rows[0]?.granted);
}

export async function createTenantDiscoverySession(sql: Sql, organizationId: string, userId: string) {
  const rows = await sql`
    INSERT INTO discovery_sessions(organization_id, user_id, status, state)
    VALUES(${organizationId}, ${userId}, 'active', '{}'::jsonb)
    RETURNING id, status
  `;
  if (!rows[0]) throw new Error('Could not create discovery session');
  return { sessionId: String(rows[0].id), status: String(rows[0].status) };
}

export async function createGuestDiscoverySession(sql: Sql) {
  const tokenBytes = crypto.getRandomValues(new Uint8Array(32));
  const token = encodeBase64Url(tokenBytes);
  const tokenHash = await sha256Hex(token);
  const expiresAt = new Date(Date.now() + GUEST_SESSION_TTL_MS).toISOString();
  const rows = await sql`
    INSERT INTO guest_discovery_sessions(token_hash, status, expires_at)
    VALUES(${tokenHash}, 'active', ${expiresAt})
    RETURNING id, status, expires_at
  `;
  if (!rows[0]) throw new Error('Could not create guest session');
  return {
    sessionId: String(rows[0].id),
    status: String(rows[0].status),
    expiresAt: String(rows[0].expires_at),
    token,
  };
}

export async function findGuestSession(sql: Sql, token: string) {
  const tokenHash = await sha256Hex(token);
  const rows = await sql`
    SELECT id, status, expires_at
    FROM guest_discovery_sessions
    WHERE token_hash = ${tokenHash}
  `;
  const row = rows[0];
  if (!row) return undefined;
  if (String(row.status) !== 'active' || new Date(String(row.expires_at)).getTime() <= Date.now()) {
    return { expired: true as const, sessionId: String(row.id) };
  }
  return { expired: false as const, sessionId: String(row.id), status: String(row.status), expiresAt: String(row.expires_at) };
}

export async function persistGuestTurn(
  sql: Sql,
  sessionId: string,
  userText: string,
  reply: { text: string; progress?: { turn?: number; missingFields?: string[] } },
  clientMessageId?: string,
) {
  await sql`
    INSERT INTO guest_discovery_messages(session_id, role, body, client_message_id)
    VALUES(${sessionId}, 'customer', ${userText}, ${clientMessageId || null})
    ON CONFLICT (session_id, client_message_id) DO NOTHING
  `;
  await sql`
    INSERT INTO guest_discovery_messages(session_id, role, body)
    VALUES(${sessionId}, 'agent', ${reply.text})
  `;
  const statePatch = JSON.stringify({
    lastReply: reply,
    turn: reply.progress?.turn || 0,
    missingFields: reply.progress?.missingFields || [],
  });
  await sql`UPDATE guest_discovery_sessions SET state = COALESCE(state, '{}'::jsonb) || ${statePatch}::jsonb, updated_at = now() WHERE id = ${sessionId}`;
}

export async function persistTenantTurn(
  sql: Sql,
  organizationId: string,
  sessionId: string,
  userText: string,
  reply: { text: string; progress?: { turn?: number; missingFields?: string[] } },
  clientMessageId?: string,
) {
  await sql`
    INSERT INTO discovery_messages(organization_id, session_id, role, body, client_message_id)
    VALUES(${organizationId}, ${sessionId}, 'customer', ${userText}, ${clientMessageId || null})
    ON CONFLICT (session_id, client_message_id) DO NOTHING
  `;
  await sql`
    INSERT INTO discovery_messages(organization_id, session_id, role, body)
    VALUES(${organizationId}, ${sessionId}, 'agent', ${reply.text})
  `;
  const statePatch = JSON.stringify({
    lastReply: reply,
    turn: reply.progress?.turn || 0,
    missingFields: reply.progress?.missingFields || [],
  });
  await sql`UPDATE discovery_sessions SET state = COALESCE(state, '{}'::jsonb) || ${statePatch}::jsonb, updated_at = now() WHERE id = ${sessionId} AND organization_id = ${organizationId}`;
}

export async function requireTenantDiscovery(
  sql: Sql,
  userId: string,
  organizationId: string,
  permission: string,
) {
  const membership = await loadMembership(sql, userId, organizationId);
  if (!canAccessTenantResource(membership, organizationId, permission)) return undefined;
  return membership;
}

export async function signAndInvokeDiscoveryAgent(
  env: DiscoveryGatewayEnv,
  input: {
    requestId: string;
    scope: 'tenant' | 'guest';
    sessionId: string;
    permissions: string[];
    userId?: string;
    organizationId?: string;
    text: string;
    clientMessageId?: string;
  },
) {
  const url = env.DISCOVERY_AGENT_URL?.trim();
  const secret = env.DISCOVERY_ASSERTION_SECRET?.trim();
  if (!url || !secret) {
    return { ok: false as const, status: 503, code: 'DISCOVERY_UNAVAILABLE', message: 'Discovery agent is not configured' };
  }
  const assertion = await signServiceAssertion(secret, {
    scope: input.scope,
    sessionId: input.sessionId,
    requestId: input.requestId,
    permissions: input.permissions,
    userId: input.userId,
    organizationId: input.organizationId,
  });
  const timeoutMs = Number(env.DISCOVERY_AGENT_TIMEOUT_MS || DISCOVERY_AGENT_TIMEOUT_MS);
  try {
    const response = await fetch(`${url.replace(/\/$/, '')}/v1/invoke`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Nu-Portals-Assertion': assertion,
        'X-Request-Id': input.requestId,
      },
      body: JSON.stringify({ text: input.text, clientMessageId: input.clientMessageId }),
      signal: AbortSignal.timeout(Number.isFinite(timeoutMs) ? timeoutMs : DISCOVERY_AGENT_TIMEOUT_MS),
    });
    const payload = await response.json().catch(() => null);
    if (response.status === 429) {
      return { ok: false as const, status: 429, code: 'RATE_LIMITED', message: 'Discovery is busy. Try again shortly.' };
    }
    if (!response.ok) {
      const code = typeof payload?.code === 'string' ? payload.code : 'DISCOVERY_UNAVAILABLE';
      const message = response.status >= 500
        ? 'Discovery agent is unavailable'
        : (typeof payload?.message === 'string' ? payload.message : 'Discovery request failed');
      return { ok: false as const, status: response.status >= 500 ? 503 : response.status, code, message };
    }
    const parsed = invokeResponseSchema.safeParse(payload);
    if (!parsed.success) {
      return { ok: false as const, status: 503, code: 'DISCOVERY_UNAVAILABLE', message: 'Discovery agent returned an invalid contract' };
    }
    return { ok: true as const, body: parsed.data };
  } catch {
    return { ok: false as const, status: 503, code: 'DISCOVERY_UNAVAILABLE', message: 'Discovery agent timed out or is unavailable' };
  }
}

export async function signAndReadDiscoverySession(
  env: DiscoveryGatewayEnv,
  input: {
    requestId: string;
    scope: 'tenant' | 'guest';
    sessionId: string;
    permissions: string[];
    userId?: string;
    organizationId?: string;
  },
) {
  const url = env.DISCOVERY_AGENT_URL?.trim();
  const secret = env.DISCOVERY_ASSERTION_SECRET?.trim();
  if (!url || !secret) {
    return { ok: false as const, status: 503, code: 'DISCOVERY_UNAVAILABLE', message: 'Discovery agent is not configured' };
  }
  const assertion = await signServiceAssertion(secret, {
    scope: input.scope,
    sessionId: input.sessionId,
    requestId: input.requestId,
    permissions: input.permissions,
    userId: input.userId,
    organizationId: input.organizationId,
  });
  try {
    const response = await fetch(`${url.replace(/\/$/, '')}/v1/session`, {
      headers: {
        'X-Nu-Portals-Assertion': assertion,
        'X-Request-Id': input.requestId,
      },
      signal: AbortSignal.timeout(DISCOVERY_AGENT_TIMEOUT_MS),
    });
    const payload = await response.json().catch(() => null);
    if (!response.ok) {
      return { ok: false as const, status: response.status >= 500 ? 503 : response.status, code: payload?.code || 'NOT_FOUND', message: payload?.message || 'Resource is not available' };
    }
    const parsed = sessionStateSchema.safeParse(payload);
    if (!parsed.success) {
      return { ok: false as const, status: 503, code: 'DISCOVERY_UNAVAILABLE', message: 'Discovery agent returned an invalid contract' };
    }
    return { ok: true as const, body: parsed.data };
  } catch {
    return { ok: false as const, status: 503, code: 'DISCOVERY_UNAVAILABLE', message: 'Discovery agent timed out or is unavailable' };
  }
}

export async function sha256Hex(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

function encodeBase64Url(bytes: Uint8Array) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}


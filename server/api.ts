import { Hono } from 'hono';
import { neon } from '@neondatabase/serverless';
import { verifyToken, createClerkClient } from '@clerk/backend';
import { verifyWebhook } from '@clerk/backend/webhooks';
import {
  onboardingSchema,
  inviteSchema,
  acceptInviteSchema,
  canInvite,
  profilePatchSchema,
  consentSchema,
  approveChangeSchema,
  AI_CONSENT_POLICY_VERSION,
} from '../shared/validation';
import { clerkAuthorizedParties } from '../shared/auth';
import {
  classifyApiPath,
  displayClerkCompatibleRole,
  isActiveMembership,
  ownerProvisioningRole,
  PERMISSIONS,
  canAccessTenantResource,
} from '../shared/authorization';
import { webhookReceipts, webhookTimestampFresh } from '../shared/webhook';
import { completePendingInvitations, findClerkUserByEmail, inviteOrganizations, isStaffRole, sendClerkInvitation, applyStaffInvitation, handleClerkUserCreated } from './staff-invitations';
import { loadMembership } from './authorization';
import { assertProfileAccess, readBusinessProfile, PROFILE_PERMISSION } from './business-profile';
import { retrieveFromDatabase } from './knowledge/retrieve';
import { embedWithOpenAI } from './knowledge/embed';
import {
  createGuestDiscoverySession,
  createTenantDiscoverySession,
  findGuestSession,
  latestAiConsentGranted,
  persistGuestTurn,
  persistTenantTurn,
  requireTenantDiscovery,
  signAndInvokeDiscoveryAgent,
} from './discovery-gateway';
import { createSessionSchema, guestCreateSchema, guestTransferSchema, invokeRequestSchema, simulationIntakeSchema } from '../shared/discovery-contracts';
import { selectGuestSummary } from '../shared/discovery-tools';
import { isAiDiscoveryApiPath, isAiDiscoveryEnabled } from '../shared/flags';
import { buildDiscoveryReport } from '../shared/report';
import { consultationRequestSchema, demoRequestSchema } from '../shared/n8n';
import { createSqlOutboxStore, executeSyntheticDemo, notifyDemoWorkflow, queueConsultation } from './n8n';

type Env = {
  DATABASE_URL: string;
  CLERK_SECRET_KEY: string;
  CLERK_PUBLISHABLE_KEY: string;
  CLERK_WEBHOOK_SECRET: string;
  CLERK_WEBHOOK_SIGNING_SECRET?: string;
  APP_ORIGIN: string;
  OPENAI_API_KEY?: string;
  DISCOVERY_AGENT_URL?: string;
  DISCOVERY_ASSERTION_SECRET?: string;
  DISCOVERY_AGENT_TIMEOUT_MS?: string;
  N8N_WEBHOOK_URL?: string;
  N8N_DEMO_WEBHOOK_URL?: string;
  N8N_CONSULTATION_WEBHOOK_URL?: string;
  N8N_WEBHOOK_SECRET?: string;
  APP_ENV?: string;
  AI_DISCOVERY_ENABLED?: string;
};

type Vars = { clerkId: string; requestId: string };

export const api = new Hono<{ Bindings: Env; Variables: Vars }>().basePath('/api');

const sqlFor = (env: Env) => {
  const sql = neon(env.DATABASE_URL);
  return async (...args: Parameters<typeof sql>) => {
    try {
      return await sql(...args);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      console.error('DATABASE ERROR:', message);
      throw err;
    }
  };
};

function requestId() {
  return crypto.randomUUID();
}

function fail(c: { json: Function }, status: number, code: string, message: string, requestIdValue: string) {
  return c.json({ code, message, error: message, requestId: requestIdValue }, status);
}

function readCookie(header: string | undefined, name: string) {
  if (!header) return '';
  const parts = header.split(';');
  for (const part of parts) {
    const [key, ...rest] = part.trim().split('=');
    if (key === name) return rest.join('=');
  }
  return '';
}

function guestTokenFromRequest(c: { req: { header: (name: string) => string | undefined } }) {
  const authorization = c.req.header('authorization') || '';
  if (/^Guest\s+/i.test(authorization)) return authorization.replace(/^Guest\s+/i, '');
  return readCookie(c.req.header('cookie'), 'np_guest');
}

api.use('*', async (c, next) => {
  c.set('requestId', requestId());
  await next();
});

api.onError((err, c) => {
  const id = c.get('requestId') || requestId();
  const message = err instanceof Error ? err.message : 'Internal server error';
  console.error('API error', message);
  return fail(c, 500, 'INTERNAL_ERROR', 'Internal server error', id);
});

api.get('/health', (c) => c.json({
  status: 'ok',
  discoveryEnabled: isAiDiscoveryEnabled(c.env),
  requestId: c.get('requestId'),
}));

api.post('/clerk-webhook', async (c) => {
  const id = c.get('requestId');
  const signingSecret = c.env.CLERK_WEBHOOK_SECRET || c.env.CLERK_WEBHOOK_SIGNING_SECRET;
  if (!signingSecret) return fail(c, 500, 'WEBHOOK_NOT_CONFIGURED', 'Webhook signing secret is not configured', id);
  let event: { type: string; data: Record<string, unknown> };
  try {
    event = (await verifyWebhook(c.req.raw, { signingSecret })) as unknown as { type: string; data: Record<string, unknown> };
  } catch {
    return fail(c, 401, 'WEBHOOK_INVALID', 'Invalid webhook signature', id);
  }
  if (!webhookTimestampFresh(c.req.header('svix-timestamp'))) {
    return fail(c, 401, 'WEBHOOK_REPLAY', 'Webhook timestamp is outside the allowed window', id);
  }
  const svixId = c.req.header('svix-id') || '';
  if (svixId && webhookReceipts.remember(svixId) === 'duplicate') {
    return c.json({ ok: true, duplicate: true, requestId: id }, 200);
  }
  try {
    if (event.type === 'user.created' || event.type === 'user.updated') {
      const sql = sqlFor(c.env);
      await handleClerkUserCreated(sql, c.env, event);
    }
    return c.json({ ok: true, requestId: id }, 200);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('Webhook handler failed', message);
    return fail(c, 500, 'WEBHOOK_HANDLER_FAILED', 'Webhook accepted but handler failed', id);
  }
});

api.use('*', async (c, next) => {
  if (isAiDiscoveryApiPath(c.req.path) && !isAiDiscoveryEnabled(c.env)) {
    return fail(c, 503, 'FEATURE_DISABLED', 'AI discovery is not enabled in this environment', c.get('requestId'));
  }
  await next();
});

api.use('*', async (c, next) => {
  const gate = classifyApiPath(c.req.path);
  if (gate === 'public') return next();
  if (gate === 'guest') return next();

  const bearer = c.req.header('authorization') || '';
  if (!bearer.startsWith('Bearer ')) return fail(c, 401, 'UNAUTHENTICATED', 'Authentication required', c.get('requestId'));
  try {
    const token = bearer.slice(7);
    const payload = await verifyToken(token, {
      secretKey: c.env.CLERK_SECRET_KEY,
      authorizedParties: clerkAuthorizedParties(c.env.APP_ORIGIN),
    });
    c.set('clerkId', payload.sub);
    await next();
  } catch {
    return fail(c, 401, 'UNAUTHENTICATED', 'Invalid session', c.get('requestId'));
  }
});

async function currentUser(env: Env, clerkId: string) {
  const sql = sqlFor(env);
  const existing = await sql`SELECT id, clerk_user_id, email, display_name, is_platform_admin, status FROM users WHERE clerk_user_id=${clerkId}`;
  if (existing[0]) {
    if (existing[0].status !== 'active') {
      const error = new Error('ACCOUNT_INACTIVE');
      throw error;
    }
    await completePendingInvitations(sql, env, existing[0]);
    return existing[0];
  }
  const identity = await createClerkClient({ secretKey: env.CLERK_SECRET_KEY }).users.getUser(clerkId);
  const primary = identity.emailAddresses.find((e) => e.id === identity.primaryEmailAddressId);
  if (!primary?.verification?.status || primary.verification.status !== 'verified') throw new Error('VERIFIED_EMAIL_REQUIRED');
  const created = (await sql`INSERT INTO users(clerk_user_id, email, display_name) VALUES(${clerkId}, ${primary.emailAddress.toLowerCase()}, ${[identity.firstName, identity.lastName].filter(Boolean).join(' ') || null}) ON CONFLICT(clerk_user_id) DO UPDATE SET email=EXCLUDED.email, updated_at=now() RETURNING id, clerk_user_id, email, display_name, is_platform_admin, status`)[0];
  if (created.status !== 'active') throw new Error('ACCOUNT_INACTIVE');
  await completePendingInvitations(sql, env, created);
  return created;
}

api.get('/me', async (c) => {
  const id = c.get('requestId');
  try {
    const sql = sqlFor(c.env);
    const user = await currentUser(c.env, c.get('clerkId'));
    const memberships = await sql`SELECT m.organization_id AS "organizationId", o.name AS "organizationName", COALESCE(array_agg(r.code) FILTER(WHERE r.code IS NOT NULL), '{}') AS roles
      FROM organization_members m
      JOIN organizations o ON o.id=m.organization_id
      LEFT JOIN user_roles ur ON ur.organization_member_id=m.id
      LEFT JOIN roles r ON r.id=ur.role_id
      WHERE m.user_id=${user.id} AND m.status='active' AND o.status='active'
      GROUP BY m.organization_id, o.name`;
    const roles = memberships.flatMap((row) => (row.roles as string[]) || []);
    const organizations = await inviteOrganizations(sql, { id: String(user.id), is_platform_admin: Boolean(user.is_platform_admin) });
    return c.json({
      user: { id: user.id, displayName: user.display_name, email: user.email },
      memberships,
      isPlatformAdmin: Boolean(user.is_platform_admin),
      canInvite: canInvite(roles, Boolean(user.is_platform_admin)),
      inviteOrganizations: organizations,
      role: displayClerkCompatibleRole(roles, Boolean(user.is_platform_admin)),
      requestId: id,
    });
  } catch (err) {
    if (err instanceof Error && err.message === 'ACCOUNT_INACTIVE') return fail(c, 403, 'ACCOUNT_INACTIVE', 'Account is not active', id);
    if (err instanceof Error && err.message === 'VERIFIED_EMAIL_REQUIRED') return fail(c, 403, 'VERIFIED_EMAIL_REQUIRED', 'Verified email required', id);
    throw err;
  }
});

api.post('/onboarding/customer', async (c) => {
  const id = c.get('requestId');
  const parsed = onboardingSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid onboarding data', id);
  const u = await currentUser(c.env, c.get('clerkId'));
  const d = parsed.data;
  const sql = sqlFor(c.env);
  const existing = await sql`SELECT id FROM organization_members WHERE user_id=${u.id} AND status='active' LIMIT 1`;
  if (existing.length) return fail(c, 409, 'ALREADY_ONBOARDED', 'Account already belongs to an organization. Contact support to add another.', id);
  const slug = (d.organizationName.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 45) || 'organization') + '-' + crypto.randomUUID().slice(0, 8);
  const ownerRole = ownerProvisioningRole();
  const maturity = d.aiMaturity || null;
  try {
    const created = await sql`WITH org AS (
 INSERT INTO organizations(name, slug, address_line1, city, region, postal_code, country, industry, website)
 VALUES(${d.organizationName}, ${slug}, ${d.addressLine1 || null}, ${d.city || null}, ${d.region || null}, ${d.postalCode || null}, ${d.country || null}, ${d.industry}, ${d.website}) RETURNING id
), member AS (
 INSERT INTO organization_members(organization_id, user_id) SELECT org.id, ${u.id} FROM org RETURNING id, organization_id
), assigned AS (
 INSERT INTO user_roles(organization_member_id, role_id) SELECT member.id, roles.id FROM member CROSS JOIN roles WHERE roles.code=${ownerRole} RETURNING id
), customer AS (
 INSERT INTO customers(organization_id, user_id, name) SELECT org.id, ${u.id}, ${d.contactName} FROM org RETURNING id
), profile AS (
 INSERT INTO business_profiles(organization_id, employee_range, services, goals, challenges, current_tools, ai_maturity)
 SELECT org.id, ${d.employeeRange}, ${d.services}, ${d.goals}, ${d.challenges}, ${d.currentTools}, ${maturity} FROM org RETURNING organization_id
), consent AS (
 INSERT INTO ai_consent_events(organization_id, user_id, policy_version, granted)
 SELECT org.id, ${u.id}, ${AI_CONSENT_POLICY_VERSION}, ${d.aiConsentGranted} FROM org RETURNING id
), audit AS (
 INSERT INTO audit_logs(organization_id, actor_user_id, action, resource_type, resource_id)
 SELECT org.id, ${u.id}, 'organization.created', 'organization', org.id FROM org CROSS JOIN assigned CROSS JOIN customer CROSS JOIN profile CROSS JOIN consent RETURNING id
) SELECT org.id FROM org JOIN audit ON true`;
    if (!created[0]) return fail(c, 503, 'ROLE_NOT_CONFIGURED', 'Customer role is not configured; run the seed script', id);
    return c.json({ organizationId: created[0].id, role: ownerRole, aiConsentGranted: d.aiConsentGranted, requestId: id }, 201);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (/unique|duplicate/i.test(message)) return fail(c, 409, 'ALREADY_ONBOARDED', 'Account already belongs to an organization. Contact support to add another.', id);
    throw err;
  }
});

api.get('/business-profile', async (c) => {
  const id = c.get('requestId');
  const organizationId = c.req.query('organizationId');
  if (!organizationId) return fail(c, 400, 'VALIDATION_ERROR', 'organizationId is required', id);
  const sql = sqlFor(c.env);
  const u = await currentUser(c.env, c.get('clerkId'));
  try {
    await assertProfileAccess(sql, String(u.id), organizationId, PROFILE_PERMISSION.read);
  } catch {
    return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
  }
  const payload = await readBusinessProfile(sql, organizationId);
  if (!payload) return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
  return c.json({ ...payload, requestId: id });
});

api.patch('/business-profile', async (c) => {
  const id = c.get('requestId');
  const parsed = profilePatchSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid profile update', id);
  const sql = sqlFor(c.env);
  const u = await currentUser(c.env, c.get('clerkId'));
  const d = parsed.data;
  try {
    await assertProfileAccess(sql, String(u.id), d.organizationId, PROFILE_PERMISSION.edit);
  } catch {
    return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
  }
  await sql`INSERT INTO business_profiles(organization_id) VALUES(${d.organizationId}) ON CONFLICT (organization_id) DO NOTHING`;
  const current = (await sql`SELECT version, employee_range, services, goals, challenges, current_tools, ai_maturity FROM business_profiles WHERE organization_id=${d.organizationId}`)[0];
  if (!current) return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
  if (Number(current.version) !== d.expectedVersion) return fail(c, 409, 'VERSION_CONFLICT', 'Profile was updated by someone else. Reload and try again.', id);
  const next = {
    employeeRange: d.employeeRange ?? current.employee_range,
    services: d.services ?? current.services,
    goals: d.goals ?? current.goals,
    challenges: d.challenges ?? current.challenges,
    currentTools: d.currentTools ?? current.current_tools,
    aiMaturity: d.aiMaturity ?? current.ai_maturity,
  };
  const updated = await sql`
    UPDATE business_profiles
    SET employee_range=${next.employeeRange}, services=${next.services}, goals=${next.goals}, challenges=${next.challenges},
        current_tools=${next.currentTools}, ai_maturity=${next.aiMaturity}, version=version+1, updated_at=now()
    WHERE organization_id=${d.organizationId} AND version=${d.expectedVersion}
    RETURNING version
  `;
  if (!updated[0]) return fail(c, 409, 'VERSION_CONFLICT', 'Profile was updated by someone else. Reload and try again.', id);
  const previousByField: Record<string, unknown> = {
    employeeRange: current.employee_range,
    services: current.services,
    goals: current.goals,
    challenges: current.challenges,
    currentTools: current.current_tools,
    aiMaturity: current.ai_maturity,
  };
  for (const field of Object.keys(previousByField)) {
    const key = field as keyof typeof d;
    if (d[key] === undefined) continue;
    await sql`
      INSERT INTO profile_change_history(organization_id, actor_user_id, field_key, previous_value, new_value, profile_version)
      VALUES(${d.organizationId}, ${u.id}, ${field}, ${JSON.stringify(previousByField[field])}::jsonb, ${JSON.stringify(d[key])}::jsonb, ${updated[0].version})
    `;
  }
  const payload = await readBusinessProfile(sql, d.organizationId);
  return c.json({ ...payload, requestId: id });
});

api.get('/knowledge/search', async (c) => {
  const id = c.get('requestId');
  const organizationId = c.req.query('organizationId');
  const query = (c.req.query('q') || '').trim();
  if (!organizationId || !query) return fail(c, 400, 'VALIDATION_ERROR', 'organizationId and q are required', id);
  const sql = sqlFor(c.env);
  const u = await currentUser(c.env, c.get('clerkId'));
  const membership = await loadMembership(sql, String(u.id), organizationId);
  if (!canAccessTenantResource(membership, organizationId, PERMISSIONS.DISCOVERY_READ)) {
    return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
  }
  const apiKey = c.env.OPENAI_API_KEY;
  if (!apiKey) return fail(c, 503, 'EMBEDDING_UNAVAILABLE', 'Embedding is not configured', id);
  const [vector] = await embedWithOpenAI([query], apiKey);
  const client = neon(c.env.DATABASE_URL);
  const items = await retrieveFromDatabase({ query: (text, params) => client.query(text, params) }, vector);
  return c.json({ items, requestId: id });
});

api.post('/discovery/sessions', async (c) => {
  const id = c.get('requestId');
  const parsed = createSessionSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid discovery session', id);
  const sql = sqlFor(c.env);
  const u = await currentUser(c.env, c.get('clerkId'));
  const membership = await requireTenantDiscovery(sql, String(u.id), parsed.data.organizationId, PERMISSIONS.DISCOVERY_USE);
  if (!membership) return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
  if (!(await latestAiConsentGranted(sql, parsed.data.organizationId, String(u.id)))) {
    return fail(c, 403, 'CONSENT_REQUIRED', 'AI discovery consent is required', id);
  }
  const session = await createTenantDiscoverySession(sql, parsed.data.organizationId, String(u.id));
  return c.json({ ...session, requestId: id }, 201);
});

api.get('/discovery/sessions', async (c) => {
  const id = c.get('requestId');
  const organizationId = c.req.query('organizationId');
  if (!organizationId) return fail(c, 400, 'VALIDATION_ERROR', 'organizationId is required', id);
  const sql = sqlFor(c.env);
  const u = await currentUser(c.env, c.get('clerkId'));
  const membership = await requireTenantDiscovery(sql, String(u.id), organizationId, PERMISSIONS.DISCOVERY_READ);
  if (!membership) return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
  const items = await sql`
    SELECT id, status, updated_at AS "updatedAt"
    FROM discovery_sessions
    WHERE organization_id=${organizationId} AND user_id=${u.id}
    ORDER BY updated_at DESC
    LIMIT 20
  `;
  return c.json({ items, organizationId, requestId: id });
});

api.get('/discovery/sessions/:sessionId', async (c) => {
  const id = c.get('requestId');
  const sessionId = c.req.param('sessionId');
  const organizationId = c.req.query('organizationId');
  if (!organizationId) return fail(c, 400, 'VALIDATION_ERROR', 'organizationId is required', id);
  const sql = sqlFor(c.env);
  const u = await currentUser(c.env, c.get('clerkId'));
  const membership = await requireTenantDiscovery(sql, String(u.id), organizationId, PERMISSIONS.DISCOVERY_READ);
  if (!membership) return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
  const row = (await sql`
    SELECT id, status, state FROM discovery_sessions WHERE id=${sessionId} AND organization_id=${organizationId} AND user_id=${u.id}
  `)[0];
  if (!row) return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
  const messages = await sql`
    SELECT role, body, created_at AS "createdAt" FROM discovery_messages
    WHERE session_id=${sessionId} AND organization_id=${organizationId}
    ORDER BY created_at
  `;
  const report = (await sql`
    SELECT version, payload FROM discovery_reports WHERE session_id=${sessionId} AND organization_id=${organizationId}
    ORDER BY version DESC LIMIT 1
  `)[0];
  const opportunities = await sql`
    SELECT payload, created_at AS "createdAt" FROM discovery_opportunities
    WHERE session_id=${sessionId} AND organization_id=${organizationId}
    ORDER BY created_at DESC LIMIT 10
  `;
  return c.json({
    sessionId,
    organizationId,
    status: row.status,
    state: row.state || {},
    messages,
    report: report || null,
    opportunities,
    requestId: id,
  });
});

api.get('/discovery/sessions/:sessionId/report', async (c) => {
  const id = c.get('requestId');
  const sessionId = c.req.param('sessionId');
  const organizationId = c.req.query('organizationId');
  if (!organizationId) return fail(c, 400, 'VALIDATION_ERROR', 'organizationId is required', id);
  const sql = sqlFor(c.env);
  const u = await currentUser(c.env, c.get('clerkId'));
  const membership = await requireTenantDiscovery(sql, String(u.id), organizationId, PERMISSIONS.DISCOVERY_READ);
  if (!membership) return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
  const version = c.req.query('version');
  const report = version
    ? (await sql`SELECT version, payload, created_at AS "createdAt" FROM discovery_reports WHERE session_id=${sessionId} AND organization_id=${organizationId} AND version=${Number(version)}`)[0]
    : (await sql`SELECT version, payload, created_at AS "createdAt" FROM discovery_reports WHERE session_id=${sessionId} AND organization_id=${organizationId} ORDER BY version DESC LIMIT 1`)[0];
  if (!report) return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
  return c.json({ sessionId, organizationId, ...report, requestId: id });
});

api.post('/discovery/sessions/:sessionId/report', async (c) => {
  const id = c.get('requestId');
  const sessionId = c.req.param('sessionId');
  const raw = await c.req.json().catch(() => ({})) as { organizationId?: string; notes?: string };
  const organizationId = c.req.query('organizationId') || raw.organizationId;
  if (!organizationId) return fail(c, 400, 'VALIDATION_ERROR', 'organizationId is required', id);
  const sql = sqlFor(c.env);
  const u = await currentUser(c.env, c.get('clerkId'));
  const membership = await requireTenantDiscovery(sql, String(u.id), organizationId, PERMISSIONS.DISCOVERY_USE);
  if (!membership) return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
  const row = (await sql`SELECT id FROM discovery_sessions WHERE id=${sessionId} AND organization_id=${organizationId} AND user_id=${u.id}`)[0];
  if (!row) return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
  const facts = await sql`
    SELECT field_key AS "fieldKey", value, source, status
    FROM business_profile_facts
    WHERE organization_id=${organizationId} AND session_id=${sessionId}
    ORDER BY created_at
  `;
  const session = (await sql`SELECT state FROM discovery_sessions WHERE id=${sessionId} AND organization_id=${organizationId}`)[0];
  const payload = buildDiscoveryReport({
    facts: facts as Array<{ fieldKey: string; value: unknown; source?: string; status?: string }>,
    knownFields: (session?.state as { knownFields?: Record<string, unknown> } | undefined)?.knownFields,
    notes: typeof raw.notes === 'string' ? raw.notes : undefined,
  });
  const saved = await sql`
    INSERT INTO discovery_reports(organization_id, session_id, version, payload)
    VALUES(
      ${organizationId},
      ${sessionId},
      (SELECT COALESCE(MAX(version), 0) + 1 FROM discovery_reports WHERE session_id=${sessionId}),
      ${JSON.stringify(payload)}::jsonb
    )
    RETURNING version, payload
  `;
  if (!saved[0]) return fail(c, 500, 'INTERNAL_ERROR', 'Could not save report', id);
  return c.json({ sessionId, organizationId, version: saved[0].version, payload: saved[0].payload, requestId: id }, 201);
});

api.post('/discovery/sessions/:sessionId/messages', async (c) => {
  const id = c.get('requestId');
  const sessionId = c.req.param('sessionId');
  const raw = await c.req.json().catch(() => null) as { text?: string; clientMessageId?: string; organizationId?: string } | null;
  const parsed = invokeRequestSchema.safeParse({ text: raw?.text, clientMessageId: raw?.clientMessageId });
  if (!parsed.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid discovery message', id);
  const orgId = c.req.query('organizationId') || raw?.organizationId;
  if (!orgId) return fail(c, 400, 'VALIDATION_ERROR', 'organizationId is required', id);
  const sql = sqlFor(c.env);
  const u = await currentUser(c.env, c.get('clerkId'));
  const membership = await requireTenantDiscovery(sql, String(u.id), orgId, PERMISSIONS.DISCOVERY_USE);
  if (!membership) return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
  if (!(await latestAiConsentGranted(sql, orgId, String(u.id)))) {
    return fail(c, 403, 'CONSENT_REQUIRED', 'AI discovery consent is required', id);
  }
  const row = (await sql`SELECT id FROM discovery_sessions WHERE id=${sessionId} AND organization_id=${orgId} AND user_id=${u.id}`)[0];
  if (!row) return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
  const remote = await signAndInvokeDiscoveryAgent(c.env, {
    requestId: id,
    scope: 'tenant',
    sessionId,
    permissions: [PERMISSIONS.DISCOVERY_USE, PERMISSIONS.DISCOVERY_READ],
    userId: String(u.id),
    organizationId: orgId,
    text: parsed.data.text,
    clientMessageId: parsed.data.clientMessageId,
  });
  if (!remote.ok) return fail(c, remote.status, remote.code, remote.message, id);
  await persistTenantTurn(sql, orgId, sessionId, parsed.data.text, remote.body.reply, parsed.data.clientMessageId);
  return c.json({ ...remote.body, requestId: id });
});

api.post('/discovery/sessions/:sessionId/demo', async (c) => {
  const id = c.get('requestId');
  const sessionId = c.req.param('sessionId');
  const raw = await c.req.json().catch(() => ({}));
  const parsed = demoRequestSchema.safeParse(raw);
  if (!parsed.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid demo request', id);
  const organizationId = c.req.query('organizationId') || (raw as { organizationId?: string }).organizationId;
  if (!organizationId) return fail(c, 400, 'VALIDATION_ERROR', 'organizationId is required', id);
  const sql = sqlFor(c.env);
  const u = await currentUser(c.env, c.get('clerkId'));
  const membership = await requireTenantDiscovery(sql, String(u.id), organizationId, PERMISSIONS.DISCOVERY_USE);
  if (!membership) return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
  const row = (await sql`SELECT id FROM discovery_sessions WHERE id=${sessionId} AND organization_id=${organizationId} AND user_id=${u.id}`)[0];
  if (!row) return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
  const result = await executeSyntheticDemo({ sessionId, inquiry: parsed.data.inquiry, templateKey: parsed.data.templateKey });
  const idempotencyKey = parsed.data.idempotencyKey || `demo:${sessionId}:${parsed.data.templateKey}`;
  await sql`
    INSERT INTO simulation_runs(organization_id, session_id, template_key, status, result, idempotency_key)
    VALUES(${organizationId}, ${sessionId}, ${result.templateKey}, 'completed', ${JSON.stringify(result)}::jsonb, ${idempotencyKey})
    ON CONFLICT (idempotency_key) DO NOTHING
  `;
  await notifyDemoWorkflow(c.env, result, idempotencyKey).catch(() => ({ notified: false }));
  return c.json({ ...result, requestId: id });
});

api.post('/discovery/sessions/:sessionId/consultation', async (c) => {
  const id = c.get('requestId');
  const sessionId = c.req.param('sessionId');
  const raw = await c.req.json().catch(() => null);
  const parsed = consultationRequestSchema.safeParse(raw);
  if (!parsed.success) return fail(c, 400, 'CONSENT_REQUIRED', 'Explicit confirmation and contact consent are required', id);
  const organizationId = c.req.query('organizationId') || (raw as { organizationId?: string } | null)?.organizationId;
  if (!organizationId) return fail(c, 400, 'VALIDATION_ERROR', 'organizationId is required', id);
  const sql = sqlFor(c.env);
  const u = await currentUser(c.env, c.get('clerkId'));
  const membership = await requireTenantDiscovery(sql, String(u.id), organizationId, PERMISSIONS.DISCOVERY_USE);
  if (!membership) return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
  if (!(await latestAiConsentGranted(sql, organizationId, String(u.id)))) {
    return fail(c, 403, 'CONSENT_REQUIRED', 'AI discovery consent is required', id);
  }
  const row = (await sql`SELECT id FROM discovery_sessions WHERE id=${sessionId} AND organization_id=${organizationId} AND user_id=${u.id}`)[0];
  if (!row) return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
  const created = await sql`
    INSERT INTO consultation_requests(organization_id, session_id, requested_by, contact_preference, idempotency_key)
    VALUES(${organizationId}, ${sessionId}, ${u.id}, ${parsed.data.contactPreference}, ${parsed.data.idempotencyKey})
    ON CONFLICT (idempotency_key) DO NOTHING
    RETURNING id
  `;
  if (!created[0]) {
    const existing = (await sql`SELECT id FROM consultation_requests WHERE idempotency_key=${parsed.data.idempotencyKey}`)[0];
    return c.json({ consultationId: existing?.id, duplicate: true, dispatched: false, requestId: id });
  }
  const queued = await queueConsultation({
    env: c.env,
    outbox: createSqlOutboxStore(sql),
    organizationId,
    sessionId,
    contactPreference: parsed.data.contactPreference,
    idempotencyKey: parsed.data.idempotencyKey,
    requestId: id,
  });
  return c.json({ consultationId: created[0].id, duplicate: queued.duplicate, dispatched: queued.dispatched, requestId: id }, 201);
});

api.post('/discovery/guest/sessions', async (c) => {
  const id = c.get('requestId');
  const parsed = guestCreateSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid guest session', id);
  const sql = sqlFor(c.env);
  const session = await createGuestDiscoverySession(sql);
  return c.json({ sessionId: session.sessionId, token: session.token, expiresAt: session.expiresAt, requestId: id }, 201);
});

api.post('/discovery/guest/sessions/:sessionId/messages', async (c) => {
  const id = c.get('requestId');
  const sessionId = c.req.param('sessionId');
  const parsed = invokeRequestSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid discovery message', id);
  const token = guestTokenFromRequest(c);
  if (!token) return fail(c, 401, 'UNAUTHENTICATED', 'Guest token required', id);
  const sql = sqlFor(c.env);
  const guest = await findGuestSession(sql, token);
  if (!guest || guest.sessionId !== sessionId) return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
  if (guest.expired) return fail(c, 401, 'GUEST_EXPIRED', 'Guest session is not available', id);
  const remote = await signAndInvokeDiscoveryAgent(c.env, {
    requestId: id,
    scope: 'guest',
    sessionId,
    permissions: [PERMISSIONS.DISCOVERY_USE, PERMISSIONS.DISCOVERY_READ],
    text: parsed.data.text,
    clientMessageId: parsed.data.clientMessageId,
  });
  if (!remote.ok) return fail(c, remote.status, remote.code, remote.message, id);
  await persistGuestTurn(sql, sessionId, parsed.data.text, remote.body.reply, parsed.data.clientMessageId);
  return c.json({ ...remote.body, organizationId: null, requestId: id });
});

api.post('/discovery/guest/sessions/:sessionId/demo', async (c) => {
  const id = c.get('requestId');
  const sessionId = c.req.param('sessionId');
  const parsed = demoRequestSchema.safeParse(await c.req.json().catch(() => ({})));
  if (!parsed.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid demo request', id);
  const token = guestTokenFromRequest(c);
  if (!token) return fail(c, 401, 'UNAUTHENTICATED', 'Guest token required', id);
  const sql = sqlFor(c.env);
  const guest = await findGuestSession(sql, token);
  if (!guest || guest.sessionId !== sessionId) return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
  if (guest.expired) return fail(c, 401, 'GUEST_EXPIRED', 'Guest session is not available', id);
  const result = await executeSyntheticDemo({ sessionId, inquiry: parsed.data.inquiry, templateKey: parsed.data.templateKey });
  return c.json({ ...result, organizationId: null, requestId: id });
});

api.get('/discovery/guest/sessions/current', async (c) => {
  const id = c.get('requestId');
  const token = guestTokenFromRequest(c);
  if (!token) return fail(c, 401, 'UNAUTHENTICATED', 'Guest token required', id);
  const sql = sqlFor(c.env);
  const guest = await findGuestSession(sql, token);
  if (!guest) return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
  if (guest.expired) return fail(c, 401, 'GUEST_EXPIRED', 'Guest session is not available', id);
  const row = (await sql`SELECT id, status, state, expires_at AS "expiresAt" FROM guest_discovery_sessions WHERE id=${guest.sessionId}`)[0];
  const messages = await sql`
    SELECT role, body, created_at AS "createdAt" FROM guest_discovery_messages
    WHERE session_id=${guest.sessionId} ORDER BY created_at
  `;
  return c.json({
    sessionId: guest.sessionId,
    organizationId: null,
    status: row?.status || guest.status,
    expiresAt: row?.expiresAt,
    state: row?.state || {},
    messages,
    requestId: id,
  });
});

api.post('/discovery/transfers', async (c) => {
  const id = c.get('requestId');
  const parsed = guestTransferSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return fail(c, 400, 'VALIDATION_ERROR', 'Explicit transfer consent and selected fields are required', id);
  const token = guestTokenFromRequest(c);
  if (!token) return fail(c, 401, 'UNAUTHENTICATED', 'Guest token required', id);
  const sql = sqlFor(c.env);
  const u = await currentUser(c.env, c.get('clerkId'));
  const membership = await requireTenantDiscovery(sql, String(u.id), parsed.data.organizationId, PERMISSIONS.DISCOVERY_USE);
  if (!membership) return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
  if (!(await latestAiConsentGranted(sql, parsed.data.organizationId, String(u.id)))) {
    return fail(c, 403, 'CONSENT_REQUIRED', 'AI discovery consent is required', id);
  }
  const guest = await findGuestSession(sql, token);
  if (!guest || guest.sessionId !== parsed.data.guestSessionId) return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
  if (guest.expired) return fail(c, 401, 'GUEST_EXPIRED', 'Guest session is not available', id);
  const row = (await sql`SELECT id, state FROM guest_discovery_sessions WHERE id=${guest.sessionId}`)[0];
  const known = ((row?.state as { knownFields?: Record<string, unknown> } | null)?.knownFields) || {};
  const copied = selectGuestSummary(known, parsed.data.selectedFields);
  const session = await createTenantDiscoverySession(sql, parsed.data.organizationId, String(u.id));
  const intro = await sql`
    INSERT INTO discovery_messages(organization_id, session_id, role, body)
    VALUES(${parsed.data.organizationId}, ${session.sessionId}, 'customer', ${'Guest summary transferred with explicit consent.'})
    RETURNING id
  `;
  for (const [fieldKey, value] of Object.entries(copied)) {
    await sql`
      INSERT INTO business_profile_facts(organization_id, session_id, message_id, field_key, value, source, status)
      VALUES(${parsed.data.organizationId}, ${session.sessionId}, ${intro[0].id}, ${fieldKey}, ${JSON.stringify(value)}::jsonb, 'customer_reported', 'reported')
    `;
  }
  return c.json({
    tenantSessionId: session.sessionId,
    guestSessionId: guest.sessionId,
    linked: false,
    copiedFields: Object.keys(copied),
    requestId: id,
  }, 201);
});

api.post('/simulations', async (c) => {
  const id = c.get('requestId');
  const parsed = simulationIntakeSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid simulation request', id);
  const sql = sqlFor(c.env);
  let token = parsed.data.guestToken || guestTokenFromRequest(c);
  let sessionId = parsed.data.sessionId;
  if (!sessionId) {
    const created = await createGuestDiscoverySession(sql);
    token = created.token;
    sessionId = created.sessionId;
  } else {
    if (!token) return fail(c, 401, 'UNAUTHENTICATED', 'Guest token required', id);
    const guest = await findGuestSession(sql, token);
    if (!guest || guest.sessionId !== sessionId) return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
    if (guest.expired) return fail(c, 401, 'GUEST_EXPIRED', 'Guest session is not available', id);
  }
  const text = parsed.data.details
    || [parsed.data.businessType, parsed.data.goals?.join('; ')].filter(Boolean).join('\n');
  if (!text) return fail(c, 400, 'VALIDATION_ERROR', 'A question or business details are required', id);
  const remote = await signAndInvokeDiscoveryAgent(c.env, {
    requestId: id,
    scope: 'guest',
    sessionId,
    permissions: [PERMISSIONS.DISCOVERY_USE, PERMISSIONS.DISCOVERY_READ],
    text,
  });
  if (!remote.ok) return fail(c, remote.status, remote.code, remote.message, id);
  await persistGuestTurn(sql, sessionId, text, remote.body.reply);
  const secure = (c.env.APP_ORIGIN || '').startsWith('https');
  c.header('Set-Cookie', `np_guest=${token}; HttpOnly; Path=/; SameSite=Lax; Max-Age=86400${secure ? '; Secure' : ''}`);
  return c.json({
    sessionId,
    organizationId: null,
    answer: remote.body.reply.text,
    reply: remote.body.reply,
    requestId: id,
  });
});

api.post('/discovery/consent', async (c) => {
  const id = c.get('requestId');
  const parsed = consentSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid consent request', id);
  const sql = sqlFor(c.env);
  const u = await currentUser(c.env, c.get('clerkId'));
  try {
    await assertProfileAccess(sql, String(u.id), parsed.data.organizationId, PROFILE_PERMISSION.read);
  } catch {
    return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
  }
  await sql`
    INSERT INTO ai_consent_events(organization_id, user_id, policy_version, granted)
    VALUES(${parsed.data.organizationId}, ${u.id}, ${parsed.data.policyVersion}, ${parsed.data.granted})
  `;
  return c.json({ ok: true, granted: parsed.data.granted, policyVersion: parsed.data.policyVersion, requestId: id });
});

api.post('/discovery/profile-changes/:changeId/approve', async (c) => {
  const id = c.get('requestId');
  const changeId = c.req.param('changeId');
  const parsed = approveChangeSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid approval', id);
  const sql = sqlFor(c.env);
  const u = await currentUser(c.env, c.get('clerkId'));
  const proposal = (await sql`SELECT id, organization_id, field_key, proposed_value, expected_version, status FROM profile_change_proposals WHERE id=${changeId}`)[0];
  if (!proposal) return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
  try {
    await assertProfileAccess(sql, String(u.id), String(proposal.organization_id), PROFILE_PERMISSION.approve);
  } catch {
    return fail(c, 404, 'NOT_FOUND', 'Resource is not available', id);
  }
  if (proposal.status !== 'pending') return fail(c, 409, 'VERSION_CONFLICT', 'Proposal is no longer pending', id);
  const updated = await sql`
    UPDATE profile_change_proposals
    SET status='approved', reviewed_by=${u.id}, reviewed_at=now()
    WHERE id=${changeId} AND status='pending'
    RETURNING id
  `;
  if (!updated[0]) return fail(c, 409, 'VERSION_CONFLICT', 'Proposal is no longer pending', id);
  return c.json({ ok: true, requestId: id });
});

api.get('/invitations', async (c) => {
  const id = c.get('requestId');
  const sql = sqlFor(c.env);
  const u = await currentUser(c.env, c.get('clerkId'));
  const organizations = await inviteOrganizations(sql, { id: String(u.id), is_platform_admin: Boolean(u.is_platform_admin) });
  const orgIds = organizations.map((org) => String(org.id));
  if (!orgIds.length) return c.json({ invitations: [], organizations, requestId: id });
  const invitations = await sql`
    SELECT i.id, i.email, i.role, i.status, i.expires_at AS "expiresAt", o.name AS "organizationName", i.organization_id AS "organizationId"
    FROM invitations i
    JOIN organizations o ON o.id = i.organization_id
    WHERE i.organization_id IN ${orgIds}
      AND i.status = 'pending'
      AND i.expires_at > now()
    ORDER BY i.created_at DESC
  `;
  return c.json({ invitations, organizations, requestId: id });
});

api.post('/invitations', async (c) => {
  const id = c.get('requestId');
  const parsed = inviteSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid invitation request', id);
  const sql = sqlFor(c.env);
  const u = await currentUser(c.env, c.get('clerkId'));
  const d = parsed.data;
  if (!isStaffRole(d.role)) return fail(c, 400, 'INVALID_ROLE', 'Role is not allowed', id);
  const membership = await loadMembership(sql, u.id, d.organizationId);
  if (!u.is_platform_admin) {
    if (!membership || !isActiveMembership(membership) || !canInvite(membership.roles, false)) {
      return fail(c, 403, 'FORBIDDEN', 'Insufficient permissions', id);
    }
  }
  const rows = await sql`INSERT INTO invitations(organization_id, email, invited_by, role, expires_at) VALUES(${d.organizationId}, ${d.email.toLowerCase()}, ${u.id}, ${d.role}, now() + interval '7 days') RETURNING id, status, email, role`;
  await sql`INSERT INTO audit_logs(organization_id, actor_user_id, action, resource_type, resource_id) VALUES(${d.organizationId}, ${u.id}, 'invitation.created', 'invitation', ${rows[0].id})`;

  const existingClerkUser = await findClerkUserByEmail(c.env, d.email.toLowerCase());
  if (existingClerkUser) {
    const dbUser = (await sql`SELECT id, clerk_user_id, email, is_platform_admin, status FROM users WHERE clerk_user_id=${existingClerkUser.id}`)[0];
    if (dbUser?.status === 'active') {
      await applyStaffInvitation(sql, { ...rows[0], organization_id: d.organizationId, role: d.role }, dbUser);
      return c.json({ ...rows[0], delivery: 'applied', requestId: id }, 201);
    }
  }

  let delivery = 'not_configured';
  try {
    await sendClerkInvitation(c.env, d.email.toLowerCase(), d.organizationId, d.role);
    delivery = 'clerk';
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.error('Clerk invitation email failed', message);
  }
  return c.json({ ...rows[0], delivery, requestId: id }, 201);
});

api.post('/invitations/accept', async (c) => {
  const id = c.get('requestId');
  const parsed = acceptInviteSchema.safeParse(await c.req.json().catch(() => null));
  if (!parsed.success) return fail(c, 400, 'VALIDATION_ERROR', 'Invalid invitation acceptance', id);
  const sql = sqlFor(c.env);
  const u = await currentUser(c.env, c.get('clerkId'));
  const invite = (await sql`
    SELECT id, organization_id, email, role, status, expires_at
    FROM invitations
    WHERE id=${parsed.data.invitationId}
  `)[0];
  if (!invite || invite.status !== 'pending' || new Date(String(invite.expires_at)) <= new Date()) {
    return fail(c, 404, 'INVITE_NOT_FOUND', 'Invitation is not available', id);
  }
  if (String(invite.email).toLowerCase() !== String(u.email).toLowerCase()) {
    return fail(c, 403, 'FORBIDDEN', 'Invitation email does not match this account', id);
  }
  if (!isStaffRole(String(invite.role))) return fail(c, 400, 'INVALID_ROLE', 'Role is not allowed', id);
  await applyStaffInvitation(sql, invite, u);
  return c.json({ ok: true, organizationId: invite.organization_id, role: invite.role, requestId: id });
});

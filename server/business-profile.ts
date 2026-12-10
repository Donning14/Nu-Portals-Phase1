import { PERMISSIONS, canAccessTenantResource } from '../shared/authorization';
import { profileIsIncomplete } from '../shared/validation';
import { loadMembership } from './authorization';

type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Record<string, unknown>[]>;

export async function assertProfileAccess(sql: Sql, userId: string, organizationId: string, permission: string) {
  const membership = await loadMembership(sql, userId, organizationId);
  if (!canAccessTenantResource(membership, organizationId, permission)) {
    const error = new Error('NOT_FOUND');
    throw error;
  }
  return membership;
}

export async function readBusinessProfile(sql: Sql, organizationId: string) {
  const org = (await sql`
    SELECT id, name, industry, website, status
    FROM organizations
    WHERE id = ${organizationId}
  `)[0];
  if (!org) return null;
  await sql`INSERT INTO business_profiles(organization_id) VALUES(${organizationId}) ON CONFLICT (organization_id) DO NOTHING`;
  const profile = (await sql`
    SELECT employee_range AS "employeeRange", services, goals, challenges, current_tools AS "currentTools",
           ai_maturity AS "aiMaturity", version, updated_at AS "updatedAt"
    FROM business_profiles
    WHERE organization_id = ${organizationId}
  `)[0];
  const facts = await sql`
    SELECT id, field_key AS "fieldKey", value, source, status, created_at AS "createdAt"
    FROM business_profile_facts
    WHERE organization_id = ${organizationId}
    ORDER BY created_at DESC
    LIMIT 50
  `;
  const pendingChanges = await sql`
    SELECT id, field_key AS "fieldKey", proposed_value AS "proposedValue", expected_version AS "expectedVersion",
           status, created_at AS "createdAt"
    FROM profile_change_proposals
    WHERE organization_id = ${organizationId} AND status = 'pending'
    ORDER BY created_at DESC
  `;
  const history = await sql`
    SELECT id, field_key AS "fieldKey", previous_value AS "previousValue", new_value AS "newValue",
           profile_version AS "profileVersion", created_at AS "createdAt"
    FROM profile_change_history
    WHERE organization_id = ${organizationId}
    ORDER BY created_at DESC
    LIMIT 25
  `;
  const consent = await sql`
    SELECT policy_version AS "policyVersion", granted, created_at AS "createdAt"
    FROM ai_consent_events
    WHERE organization_id = ${organizationId}
    ORDER BY created_at DESC
    LIMIT 20
  `;
  return {
    organization: { id: org.id, name: org.name, industry: org.industry, website: org.website, status: org.status },
    profile: profile || { version: 1, employeeRange: null, services: null, goals: [], challenges: [], currentTools: [], aiMaturity: null },
    incomplete: profileIsIncomplete(profile || {}),
    facts,
    pendingChanges,
    history,
    consent,
    latestConsent: consent[0] || null,
  };
}

export const PROFILE_PERMISSION = {
  read: PERMISSIONS.BUSINESS_PROFILE_READ,
  edit: PERMISSIONS.BUSINESS_PROFILE_EDIT,
  approve: PERMISSIONS.BUSINESS_PROFILE_APPROVE,
};

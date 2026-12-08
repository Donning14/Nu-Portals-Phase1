import { describe, it, expect } from 'vitest';
import { canInvite, onboardingSchema, inviteSchema, profilePatchSchema, consentSchema, REQUIRED_ONBOARDING_QUESTIONS } from '../shared/validation';
import {
  canAccessAppPath,
  canAccessTenantResource,
  classifyApiPath,
  displayClerkCompatibleRole,
  hasPermission,
  ownerProvisioningRole,
  PERMISSIONS,
  type MembershipSnapshot,
} from '../shared/authorization';
import { WebhookReceiptStore, webhookTimestampFresh } from '../shared/webhook';

const orgA = '11111111-1111-1111-1111-111111111111';
const orgB = '22222222-2222-2222-2222-222222222222';

function membership(overrides: Partial<MembershipSnapshot> & Pick<MembershipSnapshot, 'organizationId'>): MembershipSnapshot {
  return {
    organizationStatus: 'active',
    membershipStatus: 'active',
    userStatus: 'active',
    roles: ['customer'],
    permissionCodes: [PERMISSIONS.DISCOVERY_READ, PERMISSIONS.DISCOVERY_USE, PERMISSIONS.BUSINESS_PROFILE_READ],
    isPlatformAdmin: false,
    ...overrides,
  };
}

describe('organization-scoped invitation permission', () => {
  it('denies customer and employee', () => {
    expect(canInvite(['customer'])).toBe(false);
    expect(canInvite(['employee'])).toBe(false);
  });
  it('allows organization administrator', () => expect(canInvite(['organization_admin'])).toBe(true));
  it('allows platform administrator', () => expect(canInvite([], true)).toBe(true));
});

const validOnboarding = {
  organizationName: 'Harbor Dental',
  contactName: 'Alex Rivera',
  industry: 'Healthcare',
  employeeRange: '11-50' as const,
  services: 'Family dentistry',
  goals: ['Improve customer experience'],
  aiConsentGranted: false,
};

describe('onboarding validation', () => {
  it('requires five business questions', () => {
    expect(REQUIRED_ONBOARDING_QUESTIONS).toEqual(['organizationName', 'industry', 'employeeRange', 'services', 'goals']);
    expect(onboardingSchema.safeParse({ organizationName: 'Test' }).success).toBe(false);
    expect(onboardingSchema.safeParse(validOnboarding).success).toBe(true);
  });
  it('creates the account when AI consent is declined', () => {
    const parsed = onboardingSchema.safeParse(validOnboarding);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.aiConsentGranted).toBe(false);
  });
  it('does not require address or phone', () => {
    expect('phone' in (onboardingSchema.parse(validOnboarding) as object)).toBe(false);
    expect(onboardingSchema.safeParse(validOnboarding).success).toBe(true);
  });
  it('provisions the limited customer owner role', () => expect(ownerProvisioningRole()).toBe('customer'));
});

describe('existing accounts and consent history', () => {
  it('rejects profile edits without a version', () => {
    expect(profilePatchSchema.safeParse({ organizationId: orgA, employeeRange: '1-10' }).success).toBe(false);
  });
  it('records an explicit decline without blocking the payload', () => {
    const parsed = consentSchema.safeParse({ organizationId: orgA, granted: false });
    expect(parsed.success).toBe(true);
    if (parsed.success) expect(parsed.data.granted).toBe(false);
  });
});

describe('invitation payload', () => {
  it('rejects unapproved roles', () => {
    expect(inviteSchema.safeParse({ organizationId: orgA, email: 'a@example.com', role: 'platform_admin' }).success).toBe(false);
  });
  it('accepts approved staff roles', () => {
    expect(inviteSchema.safeParse({ organizationId: orgA, email: 'a@example.com', role: 'employee' }).success).toBe(true);
  });
});

describe('two-tenant isolation', () => {
  const tenantA = membership({ organizationId: orgA });

  it('allows an active member to read their own discovery data', () => {
    expect(canAccessTenantResource(tenantA, orgA, PERMISSIONS.DISCOVERY_READ)).toBe(true);
  });

  it('denies tenant A from reading tenant B session or profile data', () => {
    expect(canAccessTenantResource(tenantA, orgB, PERMISSIONS.DISCOVERY_READ)).toBe(false);
    expect(canAccessTenantResource(tenantA, orgB, PERMISSIONS.BUSINESS_PROFILE_READ)).toBe(false);
    expect(canAccessTenantResource(undefined, orgB, PERMISSIONS.DISCOVERY_READ)).toBe(false);
  });
});

describe('revoked membership', () => {
  it('denies the next permission check after membership is revoked', () => {
    const revoked = membership({ organizationId: orgA, membershipStatus: 'revoked' });
    expect(hasPermission(revoked, PERMISSIONS.DISCOVERY_USE)).toBe(false);
    expect(canAccessTenantResource(revoked, orgA, PERMISSIONS.DISCOVERY_READ)).toBe(false);
  });

  it('denies inactive users and organizations', () => {
    expect(hasPermission(membership({ organizationId: orgA, userStatus: 'inactive' }), PERMISSIONS.DISCOVERY_READ)).toBe(false);
    expect(hasPermission(membership({ organizationId: orgA, organizationStatus: 'inactive' }), PERMISSIONS.DISCOVERY_READ)).toBe(false);
  });
});

describe('ownership and page gates', () => {
  it('does not treat a customer owner as a staff administrator', () => {
    expect(displayClerkCompatibleRole(['customer'], false)).toBe('customer');
    expect(canAccessAppPath(['customer'], '/app/employees', false)).toBe(false);
    expect(canAccessAppPath(['customer'], '/app', false)).toBe(true);
    expect(canAccessAppPath(['customer'], '/app/ai-simulation', false)).toBe(true);
    expect(canAccessAppPath(['organization_admin'], '/app/employees', false)).toBe(true);
  });

  it('does not grant knowledge publish on a customer tenant', () => {
    const customerAdmin = membership({
      organizationId: orgA,
      roles: ['organization_admin'],
      permissionCodes: [PERMISSIONS.KNOWLEDGE_PUBLISH],
      organizationIsInternal: false,
    });
    expect(hasPermission(customerAdmin, PERMISSIONS.KNOWLEDGE_PUBLISH)).toBe(false);
  });
});

describe('guest API gate', () => {
  it('keeps health and webhooks public and guest discovery unauthenticated', () => {
    expect(classifyApiPath('/api/health')).toBe('public');
    expect(classifyApiPath('/api/clerk-webhook')).toBe('public');
    expect(classifyApiPath('/api/simulations')).toBe('guest');
    expect(classifyApiPath('/api/discovery/guest/sessions')).toBe('guest');
    expect(classifyApiPath('/api/discovery/sessions')).toBe('authenticated');
    expect(classifyApiPath('/api/discovery/transfers')).toBe('authenticated');
    expect(classifyApiPath('/api/me')).toBe('authenticated');
    expect(classifyApiPath('/api/business-profile')).toBe('authenticated');
  });
});

describe('webhook replay and idempotency', () => {
  it('rejects stale timestamps', () => {
    const sixMinutesAgo = Math.floor((Date.now() - 6 * 60 * 1000) / 1000).toString();
    expect(webhookTimestampFresh(sixMinutesAgo)).toBe(false);
    expect(webhookTimestampFresh(Math.floor(Date.now() / 1000).toString())).toBe(true);
  });

  it('accepts a svix id once and treats the second delivery as a duplicate', () => {
    const store = new WebhookReceiptStore();
    expect(store.remember('msg_1')).toBe('accepted');
    expect(store.remember('msg_1')).toBe('duplicate');
  });
});

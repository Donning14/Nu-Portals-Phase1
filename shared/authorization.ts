import { isPublicPage } from './permissions';

export const PERMISSIONS = {
  BUSINESS_PROFILE_READ: 'business_profile.read',
  BUSINESS_PROFILE_EDIT: 'business_profile.edit',
  BUSINESS_PROFILE_APPROVE: 'business_profile.approve',
  DISCOVERY_USE: 'discovery.use',
  DISCOVERY_READ: 'discovery.read',
  KNOWLEDGE_PUBLISH: 'knowledge.publish',
  INVITATIONS_CREATE: 'invitations.create',
  USERS_MANAGE: 'users.manage',
} as const;

export const APPROVED_ROLES = ['customer', 'employee', 'manager', 'organization_admin'] as const;
export const CUSTOMER_OWNER_ROLE = 'customer' as const;
export const STAFF_ADMIN_PATH_PREFIXES = ['/app/employees', '/app/admin'];

export type MembershipSnapshot = {
  organizationId: string;
  organizationStatus: string;
  membershipStatus: string;
  userStatus: string;
  roles: string[];
  permissionCodes: string[];
  isPlatformAdmin: boolean;
  organizationIsInternal?: boolean;
};

export function isApprovedRole(role: string) {
  return (APPROVED_ROLES as readonly string[]).includes(role);
}

export function isActiveMembership(membership: MembershipSnapshot) {
  return (
    membership.userStatus === 'active' &&
    membership.membershipStatus === 'active' &&
    membership.organizationStatus === 'active'
  );
}

export function hasPermission(membership: MembershipSnapshot | undefined, permission: string) {
  if (!membership || !isActiveMembership(membership)) return false;
  if (membership.isPlatformAdmin) return true;
  if (permission === PERMISSIONS.KNOWLEDGE_PUBLISH && !membership.organizationIsInternal) return false;
  return membership.permissionCodes.includes(permission);
}

export function canAccessTenantResource(
  membership: MembershipSnapshot | undefined,
  resourceOrganizationId: string,
  permission: string,
) {
  if (!membership || membership.organizationId !== resourceOrganizationId) return false;
  return hasPermission(membership, permission);
}

export function canInviteStaff(roles: string[], isPlatformAdmin = false) {
  return isPlatformAdmin || roles.includes('organization_admin');
}

export function displayClerkCompatibleRole(roles: string[], isPlatformAdmin = false) {
  if (isPlatformAdmin || roles.includes('organization_admin')) return 'executive';
  if (roles.includes('manager')) return 'manager';
  if (roles.includes('employee')) return 'employee';
  if (roles.includes('customer')) return 'customer';
  return 'user';
}

export function canAccessAppPath(roles: string[], path: string, isPlatformAdmin = false) {
  const normalized = path.replace(/\/+$/, '') || '/';
  if (isPublicPage(normalized) || normalized === '/ai-simulation') return true;
  if (isPlatformAdmin || roles.includes('organization_admin')) return true;
  if (STAFF_ADMIN_PATH_PREFIXES.some((prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`))) {
    return false;
  }
  if (normalized === '/app' || normalized.startsWith('/app/')) {
    return roles.some((role) => role === 'customer' || role === 'employee' || role === 'manager');
  }
  return true;
}

export function ownerProvisioningRole() {
  return CUSTOMER_OWNER_ROLE;
}

export const PUBLIC_API_PATHS = ['/api/health', '/api/clerk-webhook'];
export const GUEST_API_PATHS = ['/api/simulations', '/api/discovery/guest', '/api/discovery/guest/sessions'];

export function classifyApiPath(path: string): 'public' | 'guest' | 'authenticated' {
  const normalized = path.startsWith('/api') ? path : `/api${path}`;
  if (PUBLIC_API_PATHS.some((item) => normalized === item || normalized.startsWith(`${item}/`))) return 'public';
  if (GUEST_API_PATHS.some((item) => normalized === item || normalized.startsWith(`${item}/`))) return 'guest';
  return 'authenticated';
}

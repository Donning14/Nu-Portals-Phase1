import { canAccessTenantResource, type MembershipSnapshot } from '../shared/authorization';

type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<Record<string, unknown>[]>;

export async function loadMembership(sql: Sql, userId: string, organizationId: string): Promise<MembershipSnapshot | undefined> {
  const rows = await sql`
    SELECT u.status AS "userStatus", u.is_platform_admin AS "isPlatformAdmin",
           m.status AS "membershipStatus", o.status AS "organizationStatus", o.is_internal AS "organizationIsInternal",
           COALESCE(array_agg(DISTINCT r.code) FILTER (WHERE r.code IS NOT NULL), '{}') AS roles,
           COALESCE(array_agg(DISTINCT p.code) FILTER (WHERE p.code IS NOT NULL), '{}') AS "permissionCodes"
    FROM users u
    JOIN organization_members m ON m.user_id = u.id
    JOIN organizations o ON o.id = m.organization_id
    LEFT JOIN user_roles ur ON ur.organization_member_id = m.id
    LEFT JOIN roles r ON r.id = ur.role_id
    LEFT JOIN role_permissions rp ON rp.role_id = r.id
    LEFT JOIN permissions p ON p.id = rp.permission_id
    WHERE u.id = ${userId} AND m.organization_id = ${organizationId}
    GROUP BY u.status, u.is_platform_admin, m.status, o.status, o.is_internal
  `;
  const row = rows[0];
  if (!row) return undefined;
  return {
    organizationId,
    userStatus: String(row.userStatus),
    membershipStatus: String(row.membershipStatus),
    organizationStatus: String(row.organizationStatus),
    organizationIsInternal: Boolean(row.organizationIsInternal),
    isPlatformAdmin: Boolean(row.isPlatformAdmin),
    roles: (row.roles as string[]) || [],
    permissionCodes: (row.permissionCodes as string[]) || [],
  };
}

export async function requireOrgPermission(
  sql: Sql,
  userId: string,
  organizationId: string,
  permission: string,
) {
  const membership = await loadMembership(sql, userId, organizationId);
  if (!canAccessTenantResource(membership, organizationId, permission)) {
    const error = new Error('FORBIDDEN');
    (error as Error & { status: number }).status = 403;
    throw error;
  }
  return membership;
}

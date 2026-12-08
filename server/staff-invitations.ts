import { createClerkClient } from '@clerk/backend';
import { staffRoles } from '../shared/validation';

type Sql = (strings: TemplateStringsArray, ...values: unknown[]) => Promise<any[]>;

type Env = {
  DATABASE_URL: string;
  CLERK_SECRET_KEY: string;
  APP_ORIGIN: string;
};

export const INTERNAL_ORG_SLUG = 'nu-portals';

export function isStaffRole(value: string): value is (typeof staffRoles)[number] {
  return (staffRoles as readonly string[]).includes(value);
}

export function clerkRoleForStaff(role: string) {
  return role === 'organization_admin' ? 'executive' : 'employee';
}

export async function inviteOrganizations(sql: Sql, user: { id: string; is_platform_admin?: boolean }) {
  if (user.is_platform_admin) {
    return sql`
      SELECT id, name, slug, is_internal AS "isInternal"
      FROM organizations
      WHERE status = 'active'
      ORDER BY is_internal DESC, name
    `;
  }
  return sql`
    SELECT DISTINCT o.id, o.name, o.slug, o.is_internal AS "isInternal"
    FROM organization_members m
    JOIN organizations o ON o.id = m.organization_id
    JOIN user_roles ur ON ur.organization_member_id = m.id
    JOIN roles r ON r.id = ur.role_id
    WHERE m.user_id = ${user.id} AND m.status = 'active' AND o.status = 'active' AND r.code = 'organization_admin'
    ORDER BY o.is_internal DESC, o.name
  `;
}

export async function applyStaffInvitation(sql: Sql, invite: Record<string, unknown>, user: Record<string, unknown>) {
  const member = await sql`
    INSERT INTO organization_members (organization_id, user_id, status)
    VALUES (${invite.organization_id}, ${user.id}, 'active')
    ON CONFLICT (organization_id, user_id) DO UPDATE SET status = 'active'
    RETURNING id, organization_id, user_id
  `;
  if (!member[0]) throw new Error('Could not attach invited user to the organization');
  await sql`
    DELETE FROM user_roles ur
    USING roles r
    WHERE ur.organization_member_id = ${member[0].id}
    AND ur.role_id = r.id
    AND r.code IN ('customer', 'employee', 'manager', 'organization_admin')
    AND r.code <> ${invite.role}
  `;
  await sql`
    INSERT INTO user_roles (organization_member_id, role_id)
    SELECT ${member[0].id}, r.id FROM roles r WHERE r.code = ${invite.role}
    ON CONFLICT (organization_member_id, role_id) DO NOTHING
  `;
  await sql`
    INSERT INTO employees (organization_id, user_id, status)
    SELECT ${invite.organization_id}, ${user.id}, 'active'
    WHERE NOT EXISTS (
      SELECT 1 FROM employees e
      WHERE e.organization_id = ${invite.organization_id} AND e.user_id = ${user.id}
    )
  `;
  await sql`
    UPDATE invitations
    SET status = 'accepted'
    WHERE id = ${invite.id} AND status = 'pending'
  `;
  await sql`
    INSERT INTO audit_logs (organization_id, actor_user_id, action, resource_type, resource_id)
    VALUES (${invite.organization_id}, ${user.id}, 'invitation.accepted', 'invitation', ${invite.id})
  `;
}

export async function syncClerkStaffRole(env: Env, clerkUserId: string, role: string) {
  const clerk = createClerkClient({ secretKey: env.CLERK_SECRET_KEY });
  const identity = await clerk.users.getUser(clerkUserId);
  const current = String(identity.privateMetadata?.role || '');
  if (current === 'executive') return;
  const next = clerkRoleForStaff(role);
  await clerk.users.updateUser(clerkUserId, {
    privateMetadata: { ...identity.privateMetadata, role: next },
  });
}

export async function completePendingInvitations(sql: Sql, env: Env, user: Record<string, unknown>) {
  const email = String(user.email || '').toLowerCase();
  if (!email) return [];
  const pending = await sql`
    SELECT i.id, i.organization_id, i.role, i.email, i.status, i.expires_at
    FROM invitations i
    WHERE i.email = ${email}
    AND i.status = 'pending'
    AND i.expires_at > now()
    ORDER BY i.created_at
  `;
  const applied = [];
  for (const invite of pending) {
    if (!isStaffRole(String(invite.role))) continue;
    await applyStaffInvitation(sql, invite, user);
    if (user.clerk_user_id) {
      try {
        await syncClerkStaffRole(env, String(user.clerk_user_id), String(invite.role));
      } catch (error) {
        console.error('Failed to sync Clerk staff role', (error as Error).message);
      }
    }
    applied.push(invite);
  }
  return applied;
}

export async function upsertUserFromClerk(sql: Sql, identity: {
  id: string;
  firstName: string | null;
  lastName: string | null;
  emailAddresses: { id: string; emailAddress: string }[];
  primaryEmailAddressId: string | null;
}) {
  const primary = identity.emailAddresses.find((row) => row.id === identity.primaryEmailAddressId) || identity.emailAddresses[0];
  if (!primary?.emailAddress) return null;
  const displayName = [identity.firstName, identity.lastName].filter(Boolean).join(' ') || null;
  const rows = await sql`
    INSERT INTO users (clerk_user_id, email, display_name, first_name, last_name)
    VALUES (${identity.id}, ${primary.emailAddress.toLowerCase()}, ${displayName}, ${identity.firstName}, ${identity.lastName})
    ON CONFLICT (clerk_user_id) DO UPDATE SET
      email = EXCLUDED.email,
      display_name = COALESCE(EXCLUDED.display_name, users.display_name),
      first_name = COALESCE(EXCLUDED.first_name, users.first_name),
      last_name = COALESCE(EXCLUDED.last_name, users.last_name),
      updated_at = now()
    RETURNING id, clerk_user_id, email, display_name, is_platform_admin, status
  `;
  return rows[0] || null;
}

export async function findClerkUserByEmail(env: Env, email: string) {
  const clerk = createClerkClient({ secretKey: env.CLERK_SECRET_KEY });
  const result = await clerk.users.getUserList({ emailAddress: [email], limit: 1 });
  return result.data[0] || null;
}

export async function sendClerkInvitation(env: Env, email: string, organizationId: string, role: string) {
  const clerk = createClerkClient({ secretKey: env.CLERK_SECRET_KEY });
  return clerk.invitations.createInvitation({
    emailAddress: email,
    redirectUrl: `${env.APP_ORIGIN.replace(/\/$/, '')}/sign-up`,
    notify: true,
    ignoreExisting: true,
    publicMetadata: {
      nuPortalsRole: role,
      nuPortalsOrganizationId: organizationId,
    },
  });
}

export async function handleClerkUserCreated(sql: Sql, env: Env, payload: Record<string, unknown>) {
  const data = (payload.data || {}) as Record<string, unknown>;
  const userId = String(data.id || '');
  if (!userId) return { applied: 0 };
  const clerk = createClerkClient({ secretKey: env.CLERK_SECRET_KEY });
  const identity = await clerk.users.getUser(userId);
  const user = await upsertUserFromClerk(sql, identity);
  if (!user) return { applied: 0 };
  const applied = await completePendingInvitations(sql, env, user);
  if (!applied.length && !identity.privateMetadata?.role) {
    await clerk.users.updateUser(userId, { privateMetadata: { role: 'user' } });
  }
  return { applied: applied.length };
}

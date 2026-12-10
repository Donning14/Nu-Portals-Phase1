import { createClerkClient } from '@clerk/backend';
import { neon } from '@neondatabase/serverless';
import { canAccessAppPath, displayClerkCompatibleRole } from './authorization';
import { DEFAULT_ROLE, isPublicPage } from './permissions';

interface AppLoadContext {
  cloudflare: {
    env: {
      CLERK_SECRET_KEY: string;
      VITE_CLERK_PUBLISHABLE_KEY?: string;
      APP_ORIGIN: string;
      DATABASE_URL?: string;
    };
    ctx: unknown;
  };
}

export function clerkAuthorizedParties(origin: string) {
  return [...new Set([origin, 'https://nu-portals.com', 'https://www.nu-portals.com'].filter(Boolean))];
}

export async function requireRole(
  request: Request,
  context: AppLoadContext,
): Promise<{ role: string; userId: string | null }> {
  const path = new URL(request.url).pathname;

  if (isPublicPage(path)) {
    return { role: DEFAULT_ROLE, userId: null };
  }

  const env = context.cloudflare?.env;
  if (!env?.CLERK_SECRET_KEY) {
    throw new Response('Authentication is not configured.', { status: 500 });
  }
  const clerk = createClerkClient({
    secretKey: env.CLERK_SECRET_KEY,
    publishableKey: env.VITE_CLERK_PUBLISHABLE_KEY,
  });

  try {
    const session = await clerk.authenticateRequest(request, {
      secretKey: env.CLERK_SECRET_KEY,
      publishableKey: env.VITE_CLERK_PUBLISHABLE_KEY,
      authorizedParties: clerkAuthorizedParties(env.APP_ORIGIN),
    });

    if (session.status === 'handshake') {
      throw new Response(null, { status: 307, headers: session.headers });
    }

    if (!session.isSignedIn) {
      throw new Response(null, { status: 302, headers: { Location: '/sign-in' } });
    }

    const userId = session.toAuth().userId;
    if (!userId) {
      throw new Response(null, { status: 302, headers: { Location: '/sign-in' } });
    }

    if (env.DATABASE_URL) {
      const sql = neon(env.DATABASE_URL);
      const rows = await sql`
        SELECT u.status AS user_status, u.is_platform_admin,
               m.status AS membership_status, o.status AS org_status, r.code AS role
        FROM users u
        LEFT JOIN organization_members m ON m.user_id = u.id
        LEFT JOIN organizations o ON o.id = m.organization_id
        LEFT JOIN user_roles ur ON ur.organization_member_id = m.id
        LEFT JOIN roles r ON r.id = ur.role_id
        WHERE u.clerk_user_id = ${userId}
      `;
      if (rows[0] && rows[0].user_status !== 'active') {
        throw new Response('Forbidden — your account is not active.', { status: 403 });
      }
      const roles = [
        ...new Set(
          rows
            .filter((row) => row.membership_status === 'active' && row.org_status === 'active' && row.role)
            .map((row) => String(row.role)),
        ),
      ];
      const isPlatformAdmin = Boolean(rows[0]?.is_platform_admin);
      if (!canAccessAppPath(roles, path, isPlatformAdmin)) {
        throw new Response('Forbidden — your role does not have access to this page.', { status: 403 });
      }
      return { role: displayClerkCompatibleRole(roles, isPlatformAdmin), userId };
    }

    const user = await clerk.users.getUser(userId);
    const role = (user.privateMetadata?.role as string) || DEFAULT_ROLE;
    if (!canAccessAppPath([role], path, role === 'executive')) {
      throw new Response('Forbidden — your role does not have access to this page.', { status: 403 });
    }
    return { role, userId };
  } catch (err) {
    if (err instanceof Response) throw err;
    throw new Response(null, { status: 302, headers: { Location: '/sign-in' } });
  }
}

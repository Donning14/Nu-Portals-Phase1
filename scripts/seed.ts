import { neon } from '@neondatabase/serverless';
if (!process.env.DATABASE_URL) throw Error('DATABASE_URL required');
const sql = neon(process.env.DATABASE_URL);

for (const code of ['customer', 'employee', 'manager', 'organization_admin']) {
  await sql`INSERT INTO roles(code,name) VALUES(${code},${code.replaceAll('_', ' ')}) ON CONFLICT(code) DO NOTHING`;
}

const permissionPairs: Array<[string, string]> = [
  ['profile', 'read'],
  ['orders', 'read_own'],
  ['projects', 'read_assigned'],
  ['projects', 'read_team'],
  ['invitations', 'create'],
  ['users', 'manage'],
  ['business_profile', 'read'],
  ['business_profile', 'edit'],
  ['business_profile', 'approve'],
  ['discovery', 'use'],
  ['discovery', 'read'],
  ['knowledge', 'publish'],
];
for (const [resource, action] of permissionPairs) {
  const code = `${resource}.${action}`;
  await sql`INSERT INTO permissions(code,resource,action) VALUES(${code},${resource},${action}) ON CONFLICT(code) DO NOTHING`;
}

const grants: Array<[string, string]> = [
  ['customer', 'profile.read'],
  ['customer', 'orders.read_own'],
  ['customer', 'business_profile.read'],
  ['customer', 'business_profile.edit'],
  ['customer', 'discovery.use'],
  ['customer', 'discovery.read'],
  ['employee', 'profile.read'],
  ['employee', 'projects.read_assigned'],
  ['employee', 'discovery.read'],
  ['manager', 'projects.read_team'],
  ['manager', 'business_profile.read'],
  ['manager', 'discovery.read'],
  ['organization_admin', 'invitations.create'],
  ['organization_admin', 'users.manage'],
  ['organization_admin', 'business_profile.read'],
  ['organization_admin', 'business_profile.edit'],
  ['organization_admin', 'business_profile.approve'],
  ['organization_admin', 'discovery.use'],
  ['organization_admin', 'discovery.read'],
  ['organization_admin', 'knowledge.publish'],
];
for (const [role, perm] of grants) {
  await sql`INSERT INTO role_permissions(role_id,permission_id) SELECT r.id,p.id FROM roles r,permissions p WHERE r.code=${role} AND p.code=${perm} ON CONFLICT DO NOTHING`;
}

await sql`INSERT INTO organizations(name,slug,industry,city,country) VALUES('Demo Customer Alpha','demo-alpha','Professional Services','Charlotte','US'),('Demo Customer Beta','demo-beta','Construction','Raleigh','US') ON CONFLICT(slug) DO NOTHING`;
await sql`INSERT INTO organizations(name,slug,is_internal,status,industry,city,country) VALUES('Nu-Portals','nu-portals',true,'active','Professional Services','Charlotte','US') ON CONFLICT(slug) DO UPDATE SET is_internal=true, status='active', name=EXCLUDED.name, updated_at=now()`;
console.log('Seeded roles, permissions, demo customer orgs, and the internal Nu-Portals organization. No Clerk users were created.');

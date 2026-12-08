-- Staff invitations store the assigned role. Seed the internal Nu-Portals org
-- and attach existing platform administrators as organization admins.

ALTER TABLE invitations
  ADD COLUMN IF NOT EXISTS role text NOT NULL DEFAULT 'employee';

ALTER TABLE invitations
  DROP CONSTRAINT IF EXISTS invitations_role_check;

ALTER TABLE invitations
  ADD CONSTRAINT invitations_role_check
  CHECK (role IN ('employee', 'manager', 'organization_admin'));

INSERT INTO organizations (name, slug, is_internal, status, industry, city, country)
VALUES ('Nu-Portals', 'nu-portals', true, 'active', 'Professional Services', 'Charlotte', 'US')
ON CONFLICT (slug) DO UPDATE
SET is_internal = true, status = 'active', name = EXCLUDED.name, updated_at = now();

WITH staff_org AS (
  SELECT id FROM organizations WHERE slug = 'nu-portals'
), person AS (
  SELECT id FROM users WHERE is_platform_admin = true AND status = 'active'
), member AS (
  INSERT INTO organization_members (organization_id, user_id, status)
  SELECT staff_org.id, person.id, 'active' FROM staff_org CROSS JOIN person
  ON CONFLICT (organization_id, user_id) DO UPDATE SET status = 'active'
  RETURNING id, organization_id, user_id
)
INSERT INTO user_roles (organization_member_id, role_id)
SELECT member.id, roles.id
FROM member
CROSS JOIN roles
WHERE roles.code = 'organization_admin'
ON CONFLICT (organization_member_id, role_id) DO NOTHING;

INSERT INTO employees (organization_id, user_id, status)
SELECT o.id, u.id, 'active'
FROM organizations o
JOIN users u ON u.is_platform_admin = true AND u.status = 'active'
WHERE o.slug = 'nu-portals'
AND NOT EXISTS (
  SELECT 1 FROM employees e
  WHERE e.organization_id = o.id AND e.user_id = u.id
);

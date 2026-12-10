-- Least-privilege grants for the Railway discovery-agent role.
-- Do not apply to production without explicit approval. Not part of the tracked public migration runner.

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nu_portals_agent') THEN
    CREATE ROLE nu_portals_agent NOINHERIT;
  END IF;
END $$;

GRANT USAGE ON SCHEMA public TO nu_portals_agent;

GRANT SELECT, INSERT, UPDATE ON
  discovery_sessions,
  discovery_messages,
  business_profile_facts,
  profile_change_proposals,
  discovery_opportunities,
  discovery_reports,
  simulation_runs,
  discovery_feedback,
  consultation_requests,
  guest_discovery_sessions,
  guest_discovery_messages
TO nu_portals_agent;

GRANT SELECT ON
  business_profiles,
  ai_consent_events,
  knowledge_documents,
  knowledge_chunks,
  organizations,
  organization_members,
  users,
  roles,
  user_roles,
  role_permissions,
  permissions
TO nu_portals_agent;

REVOKE DELETE ON
  ai_consent_events,
  discovery_messages,
  guest_discovery_messages,
  profile_change_history
FROM nu_portals_agent;

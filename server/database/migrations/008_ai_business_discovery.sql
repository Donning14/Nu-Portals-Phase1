-- Additive AI Business Discovery objects. Safe on an existing database.
-- Do not rerun 0000_init.sql. Apply on a disposable clone before any production database.
-- Idempotent: IF NOT EXISTS / exception handlers. No DROP TABLE / TRUNCATE.

CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE IF NOT EXISTS webhook_receipts (
  id text PRIMARY KEY,
  received_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS integration_outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid REFERENCES organizations(id),
  topic text NOT NULL,
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  idempotency_key text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','processing','sent','failed')),
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at timestamptz,
  last_error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS integration_outbox_status_idx ON integration_outbox (status, next_attempt_at);

CREATE TABLE IF NOT EXISTS guest_discovery_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  token_hash text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed','cancelled','expired')),
  state jsonb NOT NULL DEFAULT '{}'::jsonb,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS guest_discovery_sessions_expiry_idx ON guest_discovery_sessions (expires_at);

CREATE TABLE IF NOT EXISTS guest_discovery_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL REFERENCES guest_discovery_sessions(id) ON DELETE CASCADE,
  role text NOT NULL CHECK (role IN ('customer','agent')),
  body text NOT NULL,
  client_message_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (session_id, client_message_id)
);

CREATE TABLE IF NOT EXISTS business_profiles (
  organization_id uuid PRIMARY KEY REFERENCES organizations(id),
  employee_range text,
  services text,
  goals text[] NOT NULL DEFAULT '{}',
  challenges text[] NOT NULL DEFAULT '{}',
  current_tools text[] NOT NULL DEFAULT '{}',
  ai_maturity text,
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO business_profiles (organization_id)
SELECT id FROM organizations
ON CONFLICT (organization_id) DO NOTHING;

CREATE TABLE IF NOT EXISTS ai_consent_events (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  user_id uuid NOT NULL REFERENCES users(id),
  policy_version text NOT NULL,
  granted boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS ai_consent_lookup ON ai_consent_events (organization_id, user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS discovery_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  user_id uuid NOT NULL REFERENCES users(id),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','completed','cancelled')),
  state jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (organization_id, id)
);

CREATE TABLE IF NOT EXISTS discovery_messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  session_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('customer','agent')),
  body text NOT NULL,
  client_message_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, session_id) REFERENCES discovery_sessions (organization_id, id),
  UNIQUE (organization_id, session_id, id),
  UNIQUE (session_id, client_message_id)
);

CREATE TABLE IF NOT EXISTS business_profile_facts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  session_id uuid NOT NULL,
  message_id uuid NOT NULL,
  field_key text NOT NULL,
  value jsonb NOT NULL,
  source text NOT NULL CHECK (source IN ('customer_reported','ai_inferred')),
  status text NOT NULL CHECK (status IN ('reported','inferred','confirmed','superseded')),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, session_id, message_id) REFERENCES discovery_messages (organization_id, session_id, id)
);
CREATE INDEX IF NOT EXISTS profile_fact_lookup ON business_profile_facts (organization_id, field_key, created_at DESC);

CREATE TABLE IF NOT EXISTS profile_change_proposals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  session_id uuid NOT NULL,
  field_key text NOT NULL,
  proposed_value jsonb NOT NULL,
  expected_version integer NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','approved','rejected','stale')),
  reviewed_by uuid REFERENCES users(id),
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, session_id) REFERENCES discovery_sessions (organization_id, id)
);

CREATE TABLE IF NOT EXISTS profile_change_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL REFERENCES organizations(id),
  actor_user_id uuid REFERENCES users(id),
  field_key text NOT NULL,
  previous_value jsonb,
  new_value jsonb,
  profile_version integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS knowledge_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_key text NOT NULL,
  version integer NOT NULL,
  title text NOT NULL,
  category text NOT NULL,
  industries text[] NOT NULL DEFAULT '{}',
  source_uri text,
  content_hash text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','approved','published','retired')),
  approved_by uuid REFERENCES users(id),
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (document_key, version)
);
CREATE UNIQUE INDEX IF NOT EXISTS knowledge_one_published ON knowledge_documents (document_key) WHERE status = 'published';

CREATE TABLE IF NOT EXISTS knowledge_chunks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES knowledge_documents(id),
  ordinal integer NOT NULL,
  content text NOT NULL,
  embedding vector(1536) NOT NULL,
  embedding_model text NOT NULL,
  UNIQUE (document_id, ordinal)
);

CREATE TABLE IF NOT EXISTS knowledge_ingestion_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id uuid NOT NULL REFERENCES knowledge_documents(id),
  status text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz,
  error_code text
);

CREATE TABLE IF NOT EXISTS discovery_opportunities (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  session_id uuid NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, session_id) REFERENCES discovery_sessions (organization_id, id)
);

CREATE TABLE IF NOT EXISTS discovery_reports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  session_id uuid NOT NULL,
  version integer NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, session_id) REFERENCES discovery_sessions (organization_id, id),
  UNIQUE (session_id, version)
);

CREATE TABLE IF NOT EXISTS simulation_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  session_id uuid NOT NULL,
  template_key text NOT NULL,
  status text NOT NULL,
  result jsonb,
  idempotency_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, session_id) REFERENCES discovery_sessions (organization_id, id)
);

CREATE TABLE IF NOT EXISTS discovery_feedback (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  session_id uuid NOT NULL,
  rating integer CHECK (rating BETWEEN 1 AND 5),
  comment text,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, session_id) REFERENCES discovery_sessions (organization_id, id)
);

CREATE TABLE IF NOT EXISTS consultation_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  session_id uuid NOT NULL,
  requested_by uuid NOT NULL REFERENCES users(id),
  contact_preference text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  idempotency_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, session_id) REFERENCES discovery_sessions (organization_id, id)
);

DO $$
DECLARE
  tenant_table text;
BEGIN
  FOREACH tenant_table IN ARRAY ARRAY[
    'business_profiles',
    'ai_consent_events',
    'discovery_sessions',
    'discovery_messages',
    'business_profile_facts',
    'profile_change_proposals',
    'profile_change_history',
    'discovery_opportunities',
    'discovery_reports',
    'simulation_runs',
    'discovery_feedback',
    'consultation_requests'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', tenant_table);
    BEGIN
      EXECUTE format(
        'CREATE POLICY %I ON %I FOR ALL
         USING (organization_id::text = nullif(current_setting(''app.current_organization_id'', true), ''''))
         WITH CHECK (organization_id::text = nullif(current_setting(''app.current_organization_id'', true), ''''))',
        tenant_table || '_tenant',
        tenant_table
      );
    EXCEPTION WHEN duplicate_object THEN
      NULL;
    END;
  END LOOP;
  ALTER TABLE guest_discovery_sessions ENABLE ROW LEVEL SECURITY;
  ALTER TABLE guest_discovery_messages ENABLE ROW LEVEL SECURITY;
  ALTER TABLE webhook_receipts ENABLE ROW LEVEL SECURITY;
  ALTER TABLE knowledge_documents ENABLE ROW LEVEL SECURITY;
  ALTER TABLE knowledge_chunks ENABLE ROW LEVEL SECURITY;
  ALTER TABLE knowledge_ingestion_runs ENABLE ROW LEVEL SECURITY;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'nu_portals_runtime') THEN
    CREATE ROLE nu_portals_runtime NOLOGIN;
  END IF;
EXCEPTION WHEN insufficient_privilege THEN
  NULL;
END $$;

DO $$
BEGIN
  GRANT USAGE ON SCHEMA public TO nu_portals_runtime;
  GRANT SELECT, INSERT, UPDATE ON
    business_profiles,
    ai_consent_events,
    discovery_sessions,
    discovery_messages,
    business_profile_facts,
    profile_change_proposals,
    profile_change_history,
    knowledge_documents,
    knowledge_chunks,
    knowledge_ingestion_runs,
    discovery_opportunities,
    discovery_reports,
    simulation_runs,
    discovery_feedback,
    consultation_requests,
    webhook_receipts,
    integration_outbox,
    guest_discovery_sessions,
    guest_discovery_messages
  TO nu_portals_runtime;
  REVOKE DELETE ON ai_consent_events, profile_change_history, webhook_receipts FROM nu_portals_runtime;
EXCEPTION WHEN undefined_object THEN
  NULL;
WHEN insufficient_privilege THEN
  NULL;
END $$;

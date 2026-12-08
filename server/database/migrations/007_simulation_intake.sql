CREATE TABLE IF NOT EXISTS simulation_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  clerk_user_id text,
  user_id uuid REFERENCES users(id),
  status text NOT NULL DEFAULT 'intake_completed',
  source_ip text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS simulation_sessions_abuse_idx ON simulation_sessions (created_at, source_ip);

CREATE TABLE IF NOT EXISTS simulation_findings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  session_id uuid NOT NULL UNIQUE REFERENCES simulation_sessions(id) ON DELETE CASCADE,
  business_type text NOT NULL,
  goals text[] NOT NULL DEFAULT '{}',
  details text NOT NULL DEFAULT '',
  payload jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

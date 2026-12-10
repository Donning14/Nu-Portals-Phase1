interface Env {
  APP_ENV: string;
  APP_ORIGIN: string;
  VITE_CLERK_PUBLISHABLE_KEY: string;
  CLERK_SECRET_KEY: string;
  CLERK_WEBHOOK_SECRET: string;
  CLERK_WEBHOOK_SIGNING_SECRET?: string;
  DATABASE_URL: string;
  N8N_WEBHOOK_URL?: string;
  N8N_DEMO_WEBHOOK_URL?: string;
  N8N_CONSULTATION_WEBHOOK_URL?: string;
  N8N_WEBHOOK_SECRET?: string;
  OPENAI_API_KEY?: string;
  DISCOVERY_AGENT_URL?: string;
  DISCOVERY_ASSERTION_SECRET?: string;
  DISCOVERY_AGENT_TIMEOUT_MS?: string;
  AI_DISCOVERY_ENABLED?: string;
}

interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException(): void;
  props: unknown;
}

declare module "virtual:react-router/server-build";

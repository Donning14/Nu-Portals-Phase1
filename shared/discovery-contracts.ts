import { z } from 'zod';

export const DISCOVERY_MESSAGE_MAX_CHARS = 4000;
export const DISCOVERY_AGENT_TIMEOUT_MS = 25_000;
export const GUEST_SESSION_TTL_MS = 24 * 60 * 60 * 1000;

export const apiErrorSchema = z.object({
  code: z.string(),
  message: z.string(),
  requestId: z.string(),
});

export const healthResponseSchema = z.object({
  status: z.literal('ok'),
  service: z.literal('discovery-agent'),
  requestId: z.string(),
  database: z.enum(['unconfigured', 'ok', 'error']).optional(),
});

export const agentReplySchema = z.object({
  text: z.string().max(8000),
  evidence: z.array(z.object({
    documentKey: z.string(),
    version: z.number().int().positive(),
    excerpt: z.string().max(600),
  })).max(5),
  progress: z.object({
    missingFields: z.array(z.string()).max(20),
    turn: z.number().int().nonnegative().optional(),
  }),
  proposedChanges: z.array(z.object({
    fieldKey: z.string(),
    proposedValue: z.unknown(),
  })).max(20),
});

export const invokeRequestSchema = z.object({
  text: z.string().trim().min(1).max(DISCOVERY_MESSAGE_MAX_CHARS),
  clientMessageId: z.string().trim().min(8).max(80).optional(),
}).strict();

export const invokeResponseSchema = z.object({
  sessionId: z.string().uuid(),
  scope: z.enum(['tenant', 'guest']),
  reply: agentReplySchema,
  requestId: z.string(),
});

export const sessionStateSchema = z.object({
  sessionId: z.string().uuid(),
  status: z.string(),
  scope: z.enum(['tenant', 'guest']),
  organizationId: z.string().uuid().nullable(),
  requestId: z.string(),
});

export const createSessionSchema = z.object({
  organizationId: z.string().uuid(),
  topic: z.string().trim().min(2).max(120).optional(),
}).strict();

export const guestCreateSchema = z.object({
  topic: z.string().trim().min(2).max(120).optional(),
}).strict();

export const guestTransferSchema = z.object({
  organizationId: z.string().uuid(),
  guestSessionId: z.string().uuid(),
  consent: z.literal(true),
  selectedFields: z.array(z.string().trim().min(2).max(80)).min(1).max(12),
}).strict();

export const simulationIntakeSchema = z.object({
  sessionId: z.string().uuid().optional(),
  guestToken: z.string().min(16).max(200).optional(),
  businessType: z.string().trim().max(120).optional(),
  goals: z.array(z.string().trim().max(120)).max(12).optional(),
  details: z.string().trim().max(DISCOVERY_MESSAGE_MAX_CHARS).optional(),
  websiteConfirm: z.string().max(0).optional(),
}).strict();

export const PHASE5_STUB_REPLY = {
  text: 'Discovery agent is ready. Ask one business question at a time. Personalized tools are enabled in the next release.',
  evidence: [] as Array<{ documentKey: string; version: number; excerpt: string }>,
  progress: { missingFields: [] as string[], turn: 0 },
  proposedChanges: [] as Array<{ fieldKey: string; proposedValue: unknown }>,
};

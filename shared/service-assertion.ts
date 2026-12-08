import { z } from 'zod';

export const ASSERTION_TTL_SECONDS = 60;
export const ASSERTION_AUDIENCE = 'discovery-agent';
export const ASSERTION_ISSUER = 'nu-portals-gateway';

export const serviceAssertionSchema = z.object({
  iss: z.literal(ASSERTION_ISSUER),
  aud: z.literal(ASSERTION_AUDIENCE),
  iat: z.number().int(),
  exp: z.number().int(),
  nonce: z.string().min(16).max(80),
  requestId: z.string().min(8).max(80),
  scope: z.enum(['tenant', 'guest']),
  sessionId: z.string().uuid(),
  userId: z.string().uuid().optional(),
  organizationId: z.string().uuid().optional(),
  permissions: z.array(z.string().min(3).max(80)).max(12),
}).superRefine((value, ctx) => {
  if (value.scope === 'guest' && (value.organizationId || value.userId)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Guest assertions cannot include tenant identity' });
  }
  if (value.scope === 'tenant' && (!value.organizationId || !value.userId)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Tenant assertions require user and organization' });
  }
  if (value.exp <= value.iat) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: 'Assertion expiry must be after issued-at' });
  }
});

export type ServiceAssertion = z.infer<typeof serviceAssertionSchema>;

export class AssertionNonceStore {
  private seen = new Map<string, number>();

  constructor(private ttlMs = ASSERTION_TTL_SECONDS * 2000) {}

  remember(nonce: string, now = Date.now()): 'accepted' | 'duplicate' {
    this.prune(now);
    if (this.seen.has(nonce)) return 'duplicate';
    this.seen.set(nonce, now);
    return 'accepted';
  }

  private prune(now: number) {
    for (const [nonce, seenAt] of this.seen) {
      if (now - seenAt > this.ttlMs) this.seen.delete(nonce);
    }
  }
}

export const assertionNonces = new AssertionNonceStore();

export async function signServiceAssertion(
  secret: string,
  input: {
    scope: 'tenant' | 'guest';
    sessionId: string;
    requestId: string;
    permissions: string[];
    userId?: string;
    organizationId?: string;
    ttlSeconds?: number;
    now?: number;
    nonce?: string;
  },
) {
  if (!secret) throw new Error('DISCOVERY_ASSERTION_SECRET is required');
  const nowSeconds = Math.floor((input.now ?? Date.now()) / 1000);
  const claims = serviceAssertionSchema.parse({
    iss: ASSERTION_ISSUER,
    aud: ASSERTION_AUDIENCE,
    iat: nowSeconds,
    exp: nowSeconds + (input.ttlSeconds ?? ASSERTION_TTL_SECONDS),
    nonce: input.nonce || crypto.randomUUID().replace(/-/g, ''),
    requestId: input.requestId,
    scope: input.scope,
    sessionId: input.sessionId,
    userId: input.userId,
    organizationId: input.organizationId,
    permissions: input.permissions,
  });
  const payload = encodeJson(claims);
  return `${payload}.${await hmacHex(secret, payload)}`;
}

export async function verifyServiceAssertion(
  secret: string,
  token: string | null | undefined,
  options: { now?: number; nonceStore?: AssertionNonceStore } = {},
): Promise<{ ok: true; claims: ServiceAssertion } | { ok: false; code: string; message: string }> {
  if (!secret) return { ok: false, code: 'ASSERTION_NOT_CONFIGURED', message: 'Service assertion secret is not configured' };
  if (!token) return { ok: false, code: 'UNAUTHENTICATED', message: 'Service assertion required' };
  const parts = token.split('.');
  if (parts.length !== 2) return { ok: false, code: 'UNAUTHENTICATED', message: 'Invalid service assertion' };
  const [payload, signature] = parts;
  const expected = await hmacHex(secret, payload);
  if (!timingSafeEqual(signature, expected)) return { ok: false, code: 'UNAUTHENTICATED', message: 'Invalid service assertion' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(decodeBase64Url(payload)));
  } catch {
    return { ok: false, code: 'UNAUTHENTICATED', message: 'Invalid service assertion' };
  }
  const claims = serviceAssertionSchema.safeParse(parsed);
  if (!claims.success) return { ok: false, code: 'UNAUTHENTICATED', message: 'Invalid service assertion' };
  const nowSeconds = Math.floor((options.now ?? Date.now()) / 1000);
  if (claims.data.exp < nowSeconds || claims.data.iat > nowSeconds + 5) {
    return { ok: false, code: 'ASSERTION_EXPIRED', message: 'Service assertion expired' };
  }
  const store = options.nonceStore || assertionNonces;
  if (store.remember(claims.data.nonce, (options.now ?? Date.now())) === 'duplicate') {
    return { ok: false, code: 'ASSERTION_REPLAY', message: 'Service assertion was already used' };
  }
  return { ok: true, claims: claims.data };
}

function encodeJson(value: unknown) {
  return encodeBase64Url(new TextEncoder().encode(JSON.stringify(value)));
}

function encodeBase64Url(bytes: Uint8Array) {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function decodeBase64Url(value: string) {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

async function hmacHex(secret: string, message: string) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(message));
  return [...new Uint8Array(signature)].map((byte) => byte.toString(16).padStart(2, '0')).join('');
}

export function timingSafeEqual(left: string, right: string) {
  const a = new TextEncoder().encode(left);
  const b = new TextEncoder().encode(right);
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i += 1) diff |= a[i] ^ b[i];
  return diff === 0;
}

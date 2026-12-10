export const WEBHOOK_MAX_SKEW_SECONDS = 300;

export function webhookTimestampFresh(
  timestampHeader: string | null | undefined,
  now = Date.now(),
  maxSkewSeconds = WEBHOOK_MAX_SKEW_SECONDS,
) {
  if (!timestampHeader) return false;
  const raw = Number(timestampHeader);
  if (!Number.isFinite(raw)) return false;
  const timestampMs = raw > 1e12 ? raw : raw * 1000;
  return Math.abs(now - timestampMs) <= maxSkewSeconds * 1000;
}

export class WebhookReceiptStore {
  private seen = new Map<string, number>();

  constructor(private ttlMs = 24 * 60 * 60 * 1000) {}

  remember(id: string, now = Date.now()): 'accepted' | 'duplicate' {
    this.prune(now);
    if (this.seen.has(id)) return 'duplicate';
    this.seen.set(id, now);
    return 'accepted';
  }

  private prune(now: number) {
    for (const [id, seenAt] of this.seen) {
      if (now - seenAt > this.ttlMs) this.seen.delete(id);
    }
  }
}

export const webhookReceipts = new WebhookReceiptStore();

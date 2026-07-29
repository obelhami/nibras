/**
 * Rate limiting — Module 1 (AUTH-01/AUTH-02 "Security Considerations":
 * brute-force protection).
 *
 * V1: in-memory sliding-window limiter, keyed by IP + route. This is enough
 * for a single-instance MVP; if Nibras is ever deployed across multiple
 * backend instances, this should move to a shared store (Redis/Turso table)
 * so limits are consistent across instances.
 *
 * ⚠️  MULTI-INSTANCE WARNING (Sécurité globale — Dev 1):
 * Each backend instance keeps its own in-memory Map. If N instances run
 * behind a load balancer, an attacker can bypass the limit by sending
 * requests across instances (each sees only 1/N of the traffic).
 *
 * Mitigation options for production:
 *   1. Sticky sessions on the load balancer (same IP → same instance).
 *   2. Replace `buckets` Map with a shared Redis store.
 *   3. Use a Turso table with TTL-based cleanup (no extra infra needed).
 *
 * For V1 single-instance deployment, the current implementation is correct.
 */

type Bucket = { count: number; resetAt: number };

const buckets = new Map<string, Bucket>();

// Warn once at startup if likely multi-instance environment
const INSTANCE_ID = process.env.INSTANCE_ID ?? process.env.FLY_MACHINE_ID ?? null;
if (INSTANCE_ID) {
  console.warn(
    `⚠️  [RateLimit] Running as instance ${INSTANCE_ID}. ` +
    `Rate limiting is in-memory and NOT shared across instances. ` +
    `Set up sticky sessions or migrate to a shared store (Redis/Turso) before scaling.`
  );
}

// Periodically drop expired buckets so the map doesn't grow forever.
setInterval(() => {
  const now = Date.now();
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}, 5 * 60_000).unref?.();

export type RateLimitResult = {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
};

/**
 * @param key       unique identifier for the caller+route, e.g. `login:1.2.3.4`.
 * @param max       max allowed attempts within the window.
 * @param windowMs  window duration in milliseconds.
 */
export function checkRateLimit(key: string, max: number, windowMs: number): RateLimitResult {
  const now = Date.now();
  const existing = buckets.get(key);

  if (!existing || existing.resetAt <= now) {
    buckets.set(key, { count: 1, resetAt: now + windowMs });
    return { allowed: true, remaining: max - 1, retryAfterSeconds: 0 };
  }

  if (existing.count >= max) {
    return {
      allowed: false,
      remaining: 0,
      retryAfterSeconds: Math.ceil((existing.resetAt - now) / 1000),
    };
  }

  existing.count += 1;
  return { allowed: true, remaining: max - existing.count, retryAfterSeconds: 0 };
}

/** Extracts a best-effort client IP from Elysia request headers. */
export function clientIpFromHeaders(headers: Record<string, string | undefined>): string {
  const forwarded = headers['x-forwarded-for'];
  if (forwarded) return forwarded.split(',')[0]!.trim();
  return headers['x-real-ip'] ?? 'unknown';
}

/**
 * Returns current bucket stats for a given key — useful for tests and admin endpoints.
 * Returns null if no bucket exists (no requests yet or window expired).
 */
export function getRateLimitInfo(key: string): { count: number; resetAt: number; remaining: number; max: number } | null {
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= Date.now()) return null;
  return { count: bucket.count, resetAt: bucket.resetAt, remaining: 0, max: 0 };
}

/**
 * Clears all rate limit buckets — useful for tests only.
 * Never call in production.
 */
export function clearRateLimitBuckets(): void {
  if (process.env.NODE_ENV === 'production') {
    console.error('⛔ clearRateLimitBuckets() called in production — ignored.');
    return;
  }
  buckets.clear();
}
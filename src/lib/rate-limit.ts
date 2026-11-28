// Best-effort in-memory rate limiting. The Compute service scales to zero
// and may run more than one instance, so this is a per-instance guard, not
// a global quota. It exists to blunt casual abuse (feedback spam, token
// farming); real abuse control belongs in front of the API if traffic grows.

interface Bucket {
  count: number;
  windowStart: number;
}

const buckets = new Map<string, Bucket>();

export function rateLimited(key: string, max: number, windowMs: number): boolean {
  const now = Date.now();
  const bucket = buckets.get(key);
  if (!bucket || now - bucket.windowStart >= windowMs) {
    buckets.set(key, { count: 1, windowStart: now });
    return false;
  }
  bucket.count += 1;
  return bucket.count > max;
}

/** Drop stale buckets so the map does not grow forever. */
export function pruneRateLimitBuckets(): void {
  const now = Date.now();
  for (const [key, bucket] of buckets) {
    if (now - bucket.windowStart > 60 * 60 * 1000) buckets.delete(key);
  }
}

setInterval(pruneRateLimitBuckets, 15 * 60 * 1000).unref();

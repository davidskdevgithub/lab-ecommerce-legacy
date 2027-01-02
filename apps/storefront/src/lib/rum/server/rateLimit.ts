import crypto from "node:crypto";

const RATE_LIMIT_RPM = 180;
const RATE_LIMIT_BURST = 40;
const PRUNE_INTERVAL_MS = 5 * 60 * 1000;
const BUCKET_TTL_MS = 10 * 60 * 1000;

interface RateLimitBucket {
  tokens: number;
  lastMs: number;
}

export interface RequestHeadersLike {
  headers: {
    get(name: string): string | null;
  };
}

const ipBuckets = new Map<string, RateLimitBucket>();
let lastPruneMs = Date.now();

export function allowRumIp(ip: string): boolean {
  const now = Date.now();
  if (now - lastPruneMs > PRUNE_INTERVAL_MS) {
    for (const [key, bucket] of ipBuckets.entries()) {
      if (now - bucket.lastMs > BUCKET_TTL_MS) {
        ipBuckets.delete(key);
      }
    }
    lastPruneMs = now;
  }

  let bucket = ipBuckets.get(ip);
  if (!bucket) {
    bucket = { tokens: RATE_LIMIT_BURST, lastMs: now };
    ipBuckets.set(ip, bucket);
  }

  const elapsedSec = (now - bucket.lastMs) / 1000;
  bucket.tokens = Math.min(
    RATE_LIMIT_BURST,
    bucket.tokens + elapsedSec * (RATE_LIMIT_RPM / 60)
  );
  bucket.lastMs = now;

  if (bucket.tokens < 1) return false;
  bucket.tokens -= 1;
  return true;
}

export function isAuthorizedSyntheticRequest(
  request: RequestHeadersLike
): boolean {
  const expected = process.env.SYNTHETIC_TRAFFIC_KEY || "";
  const provided = request.headers.get("x-synthetic-traffic-key") || "";
  if (!expected || !provided || expected.length !== provided.length) {
    return false;
  }
  try {
    return crypto.timingSafeEqual(
      Buffer.from(expected),
      Buffer.from(provided)
    );
  } catch {
    return false;
  }
}

export function extractClientIp(request: RequestHeadersLike): string {
  const xff = request.headers.get("x-forwarded-for");
  if (xff) {
    const first = xff.split(",")[0]?.trim();
    if (first) return first;
  }
  return request.headers.get("x-real-ip")?.trim() || "unknown";
}

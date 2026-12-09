interface WindowCounter {
  count: number;
  resetAt: number;
}

const counters = new Map<string, WindowCounter>();

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

/** Small in-process guard for the MVP. Use a shared Redis-backed limiter when scaling out. */
export function takeRateLimit(
  key: string,
  limit = 3,
  windowMs = 10 * 60_000,
  now = Date.now(),
): RateLimitResult {
  const current = counters.get(key);
  const bucket = !current || current.resetAt <= now
    ? { count: 0, resetAt: now + windowMs }
    : current;

  bucket.count += 1;
  counters.set(key, bucket);

  return {
    allowed: bucket.count <= limit,
    remaining: Math.max(0, limit - bucket.count),
    retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
  };
}

export function clearRateLimitsForTests(): void {
  counters.clear();
}

/**
 * In-flight advisory jobs per key, counted — one by default.
 *
 * The milestone reviewer's key is the evidence hash, and one at a time is
 * exactly right there: keying by the hash rather than just the milestone means
 * a resubmission immediately opens its own job instead of waiting out a lock
 * held by the version it just superseded, and the single slot is what stops a
 * reviewer double-clicking "Generate report" from racking up parallel OpenAI
 * calls on one evidence hash.
 *
 * A batch caller is the other case. A platform reviewing a hundred hackathon
 * submissions through the public Review API holds one key for the whole run,
 * so a single slot would serialise the entire batch behind one request at a
 * time — a lock meant to stop a double-click turning into a throughput
 * ceiling nobody asked for. Hence `limit`: the same guard, sized to the
 * caller, still bounded so one key cannot open unlimited model calls.
 *
 * Slots are tracked as deadlines rather than a count so a process dying
 * mid-request cannot leak one permanently. An in-process map is the same
 * scaling caveat as `takeRateLimit` above: fine for one instance, not for
 * several behind a load balancer.
 */
/** A slot is not held forever if a process dies mid-request. */
const JOB_LOCK_TTL_MS = 2 * 60_000;
const jobSlots = new Map<string, number[]>();

/** Drop expired slots and return what is still genuinely in flight. */
function liveSlots(key: string, now: number): number[] {
  const live = (jobSlots.get(key) ?? []).filter((deadline) => deadline > now);
  if (live.length === 0) jobSlots.delete(key);
  else jobSlots.set(key, live);
  return live;
}

export function acquireJobLock(key: string, now = Date.now(), limit = 1): boolean {
  const live = liveSlots(key, now);
  if (live.length >= Math.max(1, limit)) return false;
  jobSlots.set(key, [...live, now + JOB_LOCK_TTL_MS]);
  return true;
}

/** Release one slot — the one closest to expiring, since slots are interchangeable. */
export function releaseJobLock(key: string, now = Date.now()): void {
  const live = liveSlots(key, now);
  if (live.length === 0) return;
  const earliest = live.indexOf(Math.min(...live));
  live.splice(earliest, 1);
  if (live.length === 0) jobSlots.delete(key);
  else jobSlots.set(key, live);
}

export function inFlightJobCount(key: string, now = Date.now()): number {
  return liveSlots(key, now).length;
}

export function clearJobLocksForTests(): void {
  jobSlots.clear();
}

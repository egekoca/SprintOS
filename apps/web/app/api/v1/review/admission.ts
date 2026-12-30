import { randomUUID } from "node:crypto";

const MAX_RUNNING = 5;
const HOUR = 3_600_000;
const LEASE = 180_000;
type Admission = { status: 200; release: () => Promise<void> } | { status: 409 | 429; retry: number };

// The token belongs to this invocation. A delayed completion must not release a newer job.
const windows = new Map<string, { until: number; count: number; jobs: Map<string, number> }>();

function local(key: string, limit: number, now: number, token: string): Admission {
  const bucket = windows.get(key) ?? { until: now + HOUR, count: 0, jobs: new Map<string, number>() };
  windows.set(key, bucket);
  if (bucket.until <= now) {
    bucket.until = now + HOUR;
    bucket.count = 0;
  }
  for (const [id, deadline] of bucket.jobs) if (deadline <= now) bucket.jobs.delete(id);
  if (bucket.count >= limit) return { status: 429, retry: Math.ceil((bucket.until - now) / 1000) };
  if (bucket.jobs.size >= MAX_RUNNING) return { status: 409, retry: 5 };
  bucket.count++;
  bucket.jobs.set(token, now + LEASE);
  return { status: 200, release: async () => { bucket.jobs.delete(token); } };
}

// Fixed server-owned script. The two keys share a cluster slot. No submission enters Redis.
const RESERVE = `
local now = tonumber(ARGV[1])
redis.call("ZREMRANGEBYSCORE", KEYS[2], "-inf", now)
if tonumber(redis.call("GET", KEYS[1]) or "0") >= tonumber(ARGV[2]) then
  return {429, redis.call("PTTL", KEYS[1])}
end
if redis.call("ZCARD", KEYS[2]) >= tonumber(ARGV[3]) then return {409, 5000} end
if redis.call("INCR", KEYS[1]) == 1 then redis.call("PEXPIRE", KEYS[1], ARGV[4]) end
redis.call("ZADD", KEYS[2], now + tonumber(ARGV[5]), ARGV[6])
redis.call("PEXPIRE", KEYS[2], ARGV[5])
return {200, 0}
`;

export async function reserveReview(keyHash: string, limit: number, now = Date.now()): Promise<Admission> {
  const url = process.env.SPRINTOS_REDIS_REST_URL?.trim();
  const secret = process.env.SPRINTOS_REDIS_REST_TOKEN?.trim();
  const token = randomUUID();
  if (!url && !secret) return local(keyHash, limit, now, token);
  if (!url || !secret || new URL(url).protocol !== "https:") throw new Error("Incomplete shared quota configuration.");

  async function command(args: (string | number)[]) {
    const res = await fetch(String(url), {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(3000),
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${secret}` },
      body: JSON.stringify(args),
    });
    if (!res.ok) throw new Error("Quota store unavailable.");
    const body = await res.json() as { result?: unknown; error?: string };
    if (body.error || body.result === undefined) throw new Error("Quota operation failed.");
    return body.result;
  }
  const prefix = `sprintos:review:{${keyHash}}`;
  const jobs = `${prefix}:jobs`;
  const result = await command(["EVAL", RESERVE, 2, `${prefix}:hour`, jobs, now, limit, MAX_RUNNING, HOUR, LEASE, token]);
  if (!Array.isArray(result) || !Number.isFinite(result[1])) throw new Error("Invalid quota response.");
  const [status, wait] = result;
  if (status === 409 || status === 429) return { status, retry: Math.max(1, Math.ceil(wait / 1000)) };
  if (status !== 200) throw new Error("Invalid quota status.");
  return {
    status,
    release: async () => {
      // An expired lease is reclaimed on the next reservation even if release fails.
      await command(["ZREM", jobs, token]).catch(() => {});
    },
  };
}

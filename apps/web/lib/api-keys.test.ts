import { test } from "node:test";
import assert from "node:assert/strict";
import { generateApiKey, hashApiKey, recordApiKeyCall } from "./api-keys.ts";
import { store, type ApiKeyUsage } from "./store.ts";

/**
 * The usage store, replaced with an array for the length of one call.
 *
 * Nothing here touches a real backend: the point is what the recorder writes,
 * not where it lands.
 */
async function withStubbedUsageStore(written: ApiKeyUsage[], run: () => Promise<void>): Promise<void> {
  const readBack = store.getApiKeyUsage;
  const writeOut = store.putApiKeyUsage;

  store.getApiKeyUsage = async (keyHash, day) => written.findLast((one) => one.key_hash === keyHash && one.day === day) ?? null;
  store.putApiKeyUsage = async (usage) => {
    written.push(usage);
  };

  try {
    await run();
  } finally {
    store.getApiKeyUsage = readBack;
    store.putApiKeyUsage = writeOut;
  }
}

test("a generated key matches the sk_<hex> shape the route's Bearer regex expects", () => {
  const key = generateApiKey();
  assert.match(key, /^sk_[0-9a-f]{48}$/);
});

test("two generated keys are never the same", () => {
  assert.notEqual(generateApiKey(), generateApiKey());
});

test("hashing the same key twice gives the same hash", () => {
  const key = generateApiKey();
  assert.equal(hashApiKey(key), hashApiKey(key));
});

test("different keys hash differently", () => {
  assert.notEqual(hashApiKey(generateApiKey()), hashApiKey(generateApiKey()));
});

test("the hash is a 64-character lowercase hex sha256, matching ApiKeyRecord's own schema", () => {
  assert.match(hashApiKey(generateApiKey()), /^[0-9a-f]{64}$/);
});

/* The usage report exists to answer "which partners, how much, how did it go"
   — and the Review API's promise is that it can answer that without holding
   anything a partner sent. */

test("a recorded call counts traffic and keeps nothing about what was sent", async () => {
  const hash = "b".repeat(64);
  const written: ApiKeyUsage[] = [];

  await withStubbedUsageStore(written, async () => {
    await recordApiKeyCall(hash, "report", "deep", new Date("2026-12-12T10:00:00.000Z"));
  });

  const row = written[0];

  assert.equal(row?.calls, 1);
  assert.equal(row?.reports, 1);
  assert.equal(row?.deep, 1);
  assert.equal(row?.day, "2026-12-12");

  /* The whole row, enumerated: nothing here is a title, a criterion, a link
     or a score. If a field is ever added that could carry one, this fails. */
  assert.deepEqual(Object.keys(row ?? {}).sort(), [
    "calls",
    "day",
    "deep",
    "failed",
    "key_hash",
    "last_at",
    "refused",
    "reports",
    "standard",
  ]);
});

test("a second call the same day adds to the day rather than replacing it", async () => {
  const hash = "c".repeat(64);
  const written: ApiKeyUsage[] = [];

  await withStubbedUsageStore(written, async () => {
    await recordApiKeyCall(hash, "report", "standard", new Date("2026-12-12T10:00:00.000Z"));
    await recordApiKeyCall(hash, "refused", "standard", new Date("2026-12-12T11:00:00.000Z"));
  });

  const latest = written.at(-1);

  assert.equal(latest?.calls, 2);
  assert.equal(latest?.reports, 1);
  assert.equal(latest?.refused, 1);
});

test("a store that will not take the row loses the row, not the review", async () => {
  const original = store.getApiKeyUsage;

  store.getApiKeyUsage = async () => {
    throw new Error("the store is down");
  };

  try {
    /* Reporting is not the product: this must resolve, not throw. */
    await recordApiKeyCall("d".repeat(64), "report", "deep");
  } finally {
    store.getApiKeyUsage = original;
  }
});

test("five concurrent workers each increment the same day's usage", async () => {
  const written: ApiKeyUsage[] = [];
  await withStubbedUsageStore(written, async () => {
    await Promise.all(Array.from({ length: 5 }, () => recordApiKeyCall("a".repeat(64), "report", "standard")));
  });
  assert.equal(written.at(-1)?.reports, 5);
});

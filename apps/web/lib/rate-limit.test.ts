import { test } from "node:test";
import assert from "node:assert/strict";
import { acquireJobLock, clearJobLocksForTests, clearRateLimitsForTests, inFlightJobCount, releaseJobLock, takeRateLimit } from "./rate-limit.ts";

test("advisory requests are limited within a window and reset afterwards", () => {
  clearRateLimitsForTests();
  assert.equal(takeRateLimit("client", 2, 1_000, 0).allowed, true);
  assert.equal(takeRateLimit("client", 2, 1_000, 10).allowed, true);
  assert.equal(takeRateLimit("client", 2, 1_000, 20).allowed, false);
  assert.equal(takeRateLimit("client", 2, 1_000, 1_001).allowed, true);
});

test("a second job for the same evidence version is refused while the first is in flight", () => {
  clearJobLocksForTests();
  assert.equal(acquireJobLock("v1", 0), true);
  assert.equal(acquireJobLock("v1", 0), false);
  releaseJobLock("v1");
  assert.equal(acquireJobLock("v1", 0), true);
});

test("a different evidence version gets its own lock", () => {
  clearJobLocksForTests();
  assert.equal(acquireJobLock("v1", 0), true);
  assert.equal(acquireJobLock("v2", 0), true);
});

test("a stale lock past its TTL is reclaimed rather than stuck forever", () => {
  clearJobLocksForTests();
  assert.equal(acquireJobLock("v1", 0), true);
  assert.equal(acquireJobLock("v1", 1_000), false);
  assert.equal(acquireJobLock("v1", 3 * 60_000), true);
});

/* A batch caller holds one key for a whole run, so the lock that stops a
   double-click must not become a throughput ceiling for it. */

test("a key allowed several slots gets them, and is refused only past its limit", () => {
  clearJobLocksForTests();
  for (let i = 0; i < 5; i += 1) assert.equal(acquireJobLock("batch", 0, 5), true);
  assert.equal(acquireJobLock("batch", 0, 5), false);
  assert.equal(inFlightJobCount("batch", 0), 5);
});

test("releasing frees exactly one slot, not the whole key", () => {
  clearJobLocksForTests();
  for (let i = 0; i < 5; i += 1) acquireJobLock("batch", 0, 5);
  releaseJobLock("batch", 0);
  assert.equal(inFlightJobCount("batch", 0), 4);
  assert.equal(acquireJobLock("batch", 0, 5), true);
  assert.equal(acquireJobLock("batch", 0, 5), false);
});

test("a limit of several does not loosen a single-slot caller sharing the module", () => {
  clearJobLocksForTests();
  assert.equal(acquireJobLock("batch", 0, 5), true);
  // The milestone reviewer's own key is still one at a time.
  assert.equal(acquireJobLock("v1", 0), true);
  assert.equal(acquireJobLock("v1", 0), false);
});

test("slots held by a process that died are reclaimed past the TTL", () => {
  clearJobLocksForTests();
  for (let i = 0; i < 5; i += 1) acquireJobLock("batch", 0, 5);
  assert.equal(acquireJobLock("batch", 1_000, 5), false);
  assert.equal(inFlightJobCount("batch", 3 * 60_000), 0);
  assert.equal(acquireJobLock("batch", 3 * 60_000, 5), true);
});

test("releasing a key that holds nothing is harmless", () => {
  clearJobLocksForTests();
  releaseJobLock("never-acquired");
  assert.equal(inFlightJobCount("never-acquired"), 0);
});

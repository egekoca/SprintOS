import { test } from "node:test";
import assert from "node:assert/strict";
import { reserveReview } from "./admission.ts";

test("leases isolate keys, bound concurrency and cannot free a replacement job after expiry", async () => {
  delete process.env.SPRINTOS_REDIS_REST_URL;
  delete process.env.SPRINTOS_REDIS_REST_TOKEN;
  const acquire = (time: number) => reserveReview("one", 6, time);
  const old = await acquire(0);
  assert.equal(old.status, 200);
  for (let i = 0; i < 4; i++) assert.equal((await acquire(10)).status, 200);
  assert.equal((await acquire(11)).status, 409);
  assert.equal((await reserveReview("different", 1, 11)).status, 200);
  const replacement = await acquire(180_001);
  assert.equal(replacement.status, 200);
  await old.release();
  assert.equal((await reserveReview("one", 100, 180_002)).status, 409);
  await replacement.release();
  assert.equal((await acquire(180_002)).status, 429);
  assert.equal((await acquire(3_600_001)).status, 200);
});

test("[G-18] distributed quota fails closed, returns retry hints, releases only its own lease", async (t) => {
  process.env.SPRINTOS_REDIS_REST_URL = "https://redis.example";
  t.after(() => {
    delete process.env.SPRINTOS_REDIS_REST_URL;
    delete process.env.SPRINTOS_REDIS_REST_TOKEN;
  });
  await assert.rejects(() => reserveReview("one", 10));
  process.env.SPRINTOS_REDIS_REST_TOKEN = "test";
  const commands: unknown[][] = [];
  const results = [[429, 1250], [409, 5000], [200, 0], 1, null];
  t.mock.method(globalThis, "fetch", async (_url: string, init: RequestInit) => {
    commands.push(JSON.parse(String(init.body)));
    return Response.json({ result: results.shift() });
  });
  assert.deepEqual(await reserveReview("one", 10), { status: 429, retry: 2 });
  assert.deepEqual(await reserveReview("one", 10), { status: 409, retry: 5 });
  const ok = await reserveReview("one", 10);
  assert.equal(ok.status, 200);
  await ok.release();
  assert.deepEqual(commands[3], ["ZREM", commands[2]?.[4], commands[2]?.at(-1)]);
  await assert.rejects(() => reserveReview("one", 10));
});

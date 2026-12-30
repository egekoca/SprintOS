import { expect, test } from "@playwright/test";

/**
 * The public Review API, exercised over real HTTP rather than by importing
 * the route module directly — Next.js route handlers depend on its own
 * runtime shims (`next/server`, the `@/*` path alias) that plain Node does
 * not resolve outside of `next build`/`next start`, so this is the layer at
 * which the route's actual wiring (auth, rate limiting, deduplication, body
 * size) can honestly be tested end to end, the same reasoning
 * `public-surfaces.spec.ts` gives for testing pages in a real browser rather
 * than by importing React components.
 *
 * Minting a key requires `SPRINTOS_ADMIN_SECRET`, which `playwright.config.ts`
 * sets only for the locally-started server this file's own config spins up —
 * never for a run against a real deployment (`SPRINTOS_BASE_URL`), so the
 * key-dependent tests below skip themselves there rather than guess a secret.
 */

const againstDeployment = Boolean(process.env.SPRINTOS_BASE_URL);

test.describe("keyless surface", () => {
  test("the demo endpoint returns the fixed, non-binding sample report with no auth", async ({ request }) => {
    const res = await request.get("/api/v1/review/demo");
    expect(res.status()).toBe(200);
    const { report } = await res.json();
    expect(report.binding).toBe(false);
    expect(report.advisory_score).toBe(82);
    expect(report.recommendation).toBe("ReadyForReview");
    expect(report.report_hash).toBe(
      "sha256:4652f8319e9fc2fb21ad8ffb866309f141c95ee089cf7441b009bf581de2f87e",
    );
  });

  test("a call with no API key is refused", async ({ request }) => {
    const res = await request.post("/api/v1/review", {
      data: { title: "x", criteria: [{ id: "c1", text: "x" }], evidence_links: [{ url: "https://example.com", type: "docs" }] },
    });
    expect(res.status()).toBe(401);
  });

  test("a call with a well-formed but unknown key is refused", async ({ request }) => {
    const res = await request.post("/api/v1/review", {
      headers: { authorization: `Bearer sk_${"0".repeat(48)}` },
      data: { title: "x", criteria: [{ id: "c1", text: "x" }], evidence_links: [{ url: "https://example.com", type: "docs" }] },
    });
    expect(res.status()).toBe(401);
  });

  test("an oversized body is refused before authentication even runs", async ({ request }) => {
    const res = await request.post("/api/v1/review", {
      data: { title: "x", note: "x".repeat(40_000), criteria: [{ id: "c1", text: "x" }], evidence_links: [{ url: "https://example.com", type: "docs" }] },
    });
    expect(res.status()).toBe(413);
  });
});

test.describe("authenticated abuse paths", () => {
  test.skip(againstDeployment, "needs the local-only admin secret this config injects — not available against a real deployment");

  async function mintKey(request: import("@playwright/test").APIRequestContext, label: string, rateLimitPerHour: number) {
    const res = await request.post("/api/admin/api-keys", {
      headers: { authorization: "Bearer e2e-local-admin-secret" },
      data: { label, rate_limit_per_hour: rateLimitPerHour },
    });
    expect(res.status()).toBe(200);
    const body = await res.json();
    return body.key as string;
  }

  function reviewBody() {
    return {
      title: "e2e abuse-path check",
      criteria: [{ id: "c1", text: "placeholder" }],
      evidence_links: [{ url: "https://example.com", type: "docs" }],
    };
  }

  test("a key is rate limited at the ceiling it was minted with", async ({ request }) => {
    const key = await mintKey(request, `e2e-rate-limit-${Date.now()}`, 2);

    const first = await request.post("/api/v1/review", {
      headers: { authorization: `Bearer ${key}` },
      data: reviewBody(),
    });
    // OPENAI_API_KEY is cleared for this server, so an authenticated,
    // within-limit call reaches the route's own "no advisory service
    // configured" branch rather than calling out to OpenAI.
    expect(first.status()).toBe(503);

    const second = await request.post("/api/v1/review", {
      headers: { authorization: `Bearer ${key}` },
      data: reviewBody(),
    });
    expect(second.status()).toBe(503);

    const third = await request.post("/api/v1/review", {
      headers: { authorization: `Bearer ${key}` },
      data: reviewBody(),
    });
    expect(third.status()).toBe(429);
    expect(third.headers()["retry-after"]).toBeTruthy();
  });

  test("the API rejects ambiguous criteria and partial weights before reaching the provider", async ({ request }) => {
    const key = await mintKey(request, `e2e-rubric-${Date.now()}`, 10);
    for (const second of [{ id: "[C1]", weight_bps: 5000 }, { id: "c2" }]) {
      const res = await request.post("/api/v1/review", {
        headers: { authorization: `Bearer ${key}` },
        data: { ...reviewBody(), criteria: [
          { id: "c1", text: "Source verification", evidence_type: "source", weight_bps: 5000 },
          { text: "Project demo", ...second },
        ] },
      });
      expect(res.status()).toBe(400);
    }
  });

  test("keys with the same display name have independent quotas", async ({ request }) => {
    const label = `e2e-two-keys-${Date.now()}`;
    for (let i = 0; i < 2; i++) {
      const key = await mintKey(request, label, 1);
      const res = await request.post("/api/v1/review", {
        headers: { authorization: `Bearer ${key}` },
        data: reviewBody(),
      });
      expect(res.status()).toBe(503);
    }
  });
});

/* The console reads the partner list and their traffic. It is behind the same
   server-only secret the mint is, and it must stay that way: the list of who
   integrates with SprintOS is not public, even though no key in it is usable. */
test.describe("the partner console", () => {
  test("the report is refused without the admin secret", async ({ request }) => {
    const res = await request.get("/api/admin/api-keys");

    expect(res.status()).toBe(401);
  });

  test("the report lists partners and their traffic, and carries nothing a partner sent", async ({ request }) => {
    const res = await request.get("/api/admin/api-keys", {
      headers: { authorization: "Bearer e2e-local-admin-secret" },
    });

    expect(res.status()).toBe(200);

    const { partners } = (await res.json()) as { partners: Array<Record<string, unknown>> };

    expect(Array.isArray(partners)).toBe(true);

    for (const partner of partners) {
      /* Enumerated rather than spot-checked: a field added later that could
         carry a submission's title, criteria or links fails here. */
      expect(Object.keys(partner).sort()).toEqual([
        "calls",
        "created_at",
        "days",
        "deep",
        "failed",
        "key_prefix",
        "label",
        "last_at",
        "rate_limit_per_hour",
        "refused",
        "reports",
        "standard",
      ]);

      /* The hash is not a secret, but the whole of it is an identifier people
         start passing around. The label is the identifier. */
      expect(String(partner["key_prefix"])).toHaveLength(8);
    }
  });
});

/* The one-off migration that stamps each settlement entry with the network it
   was read from. It runs server-side because the storage credential lives
   there and nowhere else, which means the admin secret is the only thing
   standing in front of a write to the live store. */
test.describe("the activity backfill", () => {
  test("is refused without the admin secret", async ({ request }) => {
    const res = await request.post("/api/admin/backfill-activity");

    expect(res.status()).toBe(401);
  });

  test("changes nothing unless it is asked to in so many words", async ({ request }) => {
    const res = await request.post("/api/admin/backfill-activity", {
      headers: { authorization: "Bearer e2e-local-admin-secret" },
    });

    expect(res.status()).toBe(200);

    const body = (await res.json()) as { written: boolean; note?: string };

    /* A migration that wrote by default would be one curl away from a store
       nobody meant to change. The dry run is the default and says so. */
    expect(body.written).toBe(false);
    expect(body.note).toContain("Nothing was changed");
  });
});

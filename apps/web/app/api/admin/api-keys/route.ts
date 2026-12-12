import { NextResponse } from "next/server";
import { generateApiKey, hashApiKey } from "@/lib/api-keys";
import { ApiKeyRecord, StoreUnavailableError, store } from "@/lib/store";
import { requestBodyIsTooLarge } from "@/lib/request-security";

/**
 * Mint one Review API key.
 *
 * Deliberately not self-serve: a partner integration like StelHacks gets a
 * key handed to it after a real conversation, not through a public signup
 * form this deployment would then have to police on its own. Guarded by a
 * server-only secret that never reaches a browser.
 */
export const runtime = "nodejs";

/** The same server-only secret the mint is behind. Never reaches a browser except as the operator types it. */
function authorized(request: Request): boolean | null {
  const secret = process.env.SPRINTOS_ADMIN_SECRET;
  if (!secret) return null;
  return (request.headers.get("authorization") ?? "") === `Bearer ${secret}`;
}

/**
 * Who holds a key, and how much they have used it.
 *
 * Read-only, and deliberately thin: this answers "which partners are
 * integrated, how much traffic have they sent, and how did it go" without
 * reaching for anything about what they sent. `docs/REVIEW-API.md` promises
 * no submission, rubric or evidence link is stored, and a usage report is
 * not a reason to start.
 *
 * The key hash is returned only as a short prefix. It is not a secret — the
 * secret was hashed to make it — but a full hash is an invitation to treat
 * it as an identifier to pass around, and the label is the identifier.
 */
export async function GET(request: Request) {
  const ok = authorized(request);
  if (ok === null) {
    return NextResponse.json({ error: "This deployment has no admin secret configured." }, { status: 503 });
  }
  if (!ok) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  try {
    const keys = await store.listApiKeys();
    const partners = await Promise.all(
      keys.map(async (key) => {
        const days = (await store.listApiKeyUsage(key.key_hash)).sort((a, b) => a.day.localeCompare(b.day));
        const sum = (pick: (one: (typeof days)[number]) => number) => days.reduce((n, one) => n + pick(one), 0);

        return {
          label: key.label,
          created_at: key.created_at,
          rate_limit_per_hour: key.rate_limit_per_hour,
          key_prefix: key.key_hash.slice(0, 8),
          calls: sum((one) => one.calls),
          reports: sum((one) => one.reports),
          refused: sum((one) => one.refused),
          failed: sum((one) => one.failed),
          standard: sum((one) => one.standard),
          deep: sum((one) => one.deep),
          last_at: days.at(-1)?.last_at ?? null,
          days: days.map((one) => ({
            day: one.day,
            calls: one.calls,
            reports: one.reports,
            refused: one.refused,
            failed: one.failed,
            deep: one.deep,
          })),
        };
      }),
    );

    /* Busiest first: the question this page answers is which partners are
       actually using it, and an alphabetical list buries that. */
    partners.sort((a, b) => b.calls - a.calls || a.label.localeCompare(b.label));

    return NextResponse.json({ partners });
  } catch (err) {
    if (err instanceof StoreUnavailableError) {
      return NextResponse.json({ error: err.message }, { status: 503 });
    }
    return NextResponse.json({ error: "The report could not be read." }, { status: 500 });
  }
}

export async function POST(request: Request) {
  const ok = authorized(request);
  if (ok === null) {
    return NextResponse.json({ error: "This deployment has no admin secret configured." }, { status: 503 });
  }
  if (!ok) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }
  if (requestBodyIsTooLarge(request)) {
    return NextResponse.json({ error: "Request body is too large." }, { status: 413 });
  }

  let body: { label?: unknown; rate_limit_per_hour?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Expected a JSON body." }, { status: 400 });
  }
  const label = typeof body.label === "string" ? body.label.trim() : "";
  if (!label || label.length > 100) {
    return NextResponse.json({ error: "Send a label up to 100 characters, naming who this key is for." }, { status: 400 });
  }

  const key = generateApiKey();
  const record = ApiKeyRecord.parse({
    key_hash: hashApiKey(key),
    label,
    created_at: new Date().toISOString(),
    ...(body.rate_limit_per_hour !== undefined ? { rate_limit_per_hour: body.rate_limit_per_hour } : {}),
  });

  try {
    await store.putApiKey(record);
    // The only response that ever carries the raw key. Lost means re-minted.
    return NextResponse.json({ key, label, rate_limit_per_hour: record.rate_limit_per_hour });
  } catch (err) {
    if (err instanceof StoreUnavailableError) {
      return NextResponse.json({ error: err.message }, { status: 503 });
    }
    return NextResponse.json({ error: "The key could not be stored." }, { status: 500 });
  }
}

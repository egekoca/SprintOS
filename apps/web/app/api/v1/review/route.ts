import { NextResponse } from "next/server";
import {
  AdvisoryUnavailableError, GitHubUnavailableError, ReportValidationError, ReviewRequest, reviewSubmission,
} from "@sprintos/advisory";
import { reserveReview } from "./admission";
import { hashApiKey, recordApiKeyCall } from "@/lib/api-keys";
import { StoreUnavailableError, store } from "@/lib/store";
import { readBoundedJson, requestBodyIsTooLarge } from "@/lib/request-security";

/**
 * The public Review API.
 *
 * For a platform that is not a SprintOS engagement at all — a hackathon
 * judging a submission against a fixed rubric is the same shape of problem
 * as milestone review, without an escrow contract behind it. This wraps the
 * same advisory pipeline `/api/advisory` uses, with the same guarantee: the
 * response is a score, a checklist and a recommendation, never a decision.
 * Nothing this route returns can approve, pay, or rank anyone out — a human
 * at the calling platform reads it the way a SprintOS reviewer does.
 *
 * Authenticated by a bearer API key minted through `/api/admin/api-keys`,
 * not the same-origin check the rest of this app's writes use — the entire
 * point of this route is to be called from somewhere else.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export const maxDuration = 180;

async function authenticate(
  request: Request,
): Promise<{ rateLimitPerHour: number; keyHash: string } | null> {
  const auth = request.headers.get("authorization") ?? "";
  const match = auth.match(/^Bearer (sk_[0-9a-f]+)$/);
  const presented = match?.[1];
  if (!presented) return null;
  const keyHash = hashApiKey(presented);
  const record = await store.getApiKey(keyHash);
  return record ? { rateLimitPerHour: record.rate_limit_per_hour, keyHash } : null;
}

export async function POST(request: Request) {
  if (requestBodyIsTooLarge(request)) {
    return NextResponse.json({ error: "Request body is too large." }, { status: 413 });
  }

  let caller: { rateLimitPerHour: number; keyHash: string } | null;
  try {
    caller = await authenticate(request);
  } catch (err) {
    if (err instanceof StoreUnavailableError) {
      return NextResponse.json({ error: err.message }, { status: 503 });
    }
    throw err;
  }
  if (!caller) {
    return NextResponse.json({ error: "Send a valid Review API key as a Bearer token." }, { status: 401 });
  }

  const slot = await reserveReview(caller.keyHash, caller.rateLimitPerHour).catch(() => null);
  if (!slot) {
    return NextResponse.json({ error: "The review quota service is unavailable." },
      { status: 503, headers: { "retry-after": "10" } });
  }
  if (slot.status !== 200) {
    await recordApiKeyCall(caller.keyHash, "refused", null);
    return NextResponse.json(
      { error: slot.status === 429 ? "Too many requests for this key this hour." : "Five reviews are already running." },
      { status: slot.status, headers: { "retry-after": String(slot.retry) } },
    );
  }

  let kind: "standard" | "deep" | null = null;
  let outcome: "report" | "refused" | "failed" = "failed";
  try {
    const input = await readBoundedJson(request);
    if (input.tooLarge) {
      outcome = "refused";
      return NextResponse.json({ error: "Request body is too large." }, { status: 413 });
    }
    const parsed = ReviewRequest.safeParse(input.body);
    if (!parsed.success) {
      outcome = "refused";
      return NextResponse.json({ error: "Invalid request.", issues: parsed.error.issues }, { status: 400 });
    }
    kind = parsed.data.kind;
    if (!process.env.OPENAI_API_KEY?.trim()) {
      return NextResponse.json({ error: "This deployment has no advisory service configured." }, { status: 503 });
    }

    const result = await reviewSubmission(parsed.data);
    outcome = "report";
    return NextResponse.json(result, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err) {
    if (err instanceof ReportValidationError) {
      return NextResponse.json({ error: err.message, problems: err.problems }, { status: 422 });
    }
    if (err instanceof AdvisoryUnavailableError || err instanceof GitHubUnavailableError) {
      return NextResponse.json({ error: err.message }, { status: 503, headers: { "retry-after": "30" } });
    }
    return NextResponse.json({ error: "The review could not be produced." }, { status: 500 });
  } finally {
    await Promise.all([slot.release(), recordApiKeyCall(caller.keyHash, outcome, kind)]);
  }
}

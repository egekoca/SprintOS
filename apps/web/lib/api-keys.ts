import { createHash, randomBytes } from "node:crypto";
import { ApiKeyUsage, store } from "./store.ts";

/**
 * Review API keys.
 *
 * The key itself is shown to its issuer exactly once, at mint time, and
 * never again — the store only ever holds its sha256 hash, so a leaked
 * document store (or a leaked backup of it) hands an attacker nothing
 * usable, the same reasoning session tokens get hashed for.
 */

export function generateApiKey(): string {
  return `sk_${randomBytes(24).toString("hex")}`;
}

export function hashApiKey(key: string): string {
  return createHash("sha256").update(key, "utf8").digest("hex");
}

/**
 * Count one call against a key's day, and record nothing about what it said.
 *
 * The Review API's promise is that no submission, rubric or evidence link is
 * stored. A usage report that reached for any of those to be more useful
 * would be spending a guarantee partners rely on, so this takes a hash, a
 * day and an outcome — and the outcome is one of four words.
 *
 * Never throws. A usage row that cannot be written is a gap in a report; a
 * usage row that fails a review the caller already paid for is a defect.
 */
export async function recordApiKeyCall(
  keyHash: string,
  outcome: "report" | "refused" | "failed",
  kind: "standard" | "deep" | null,
  now = new Date(),
): Promise<void> {
  try {
    const day = now.toISOString().slice(0, 10);
    const existing = (await store.listApiKeyUsage(keyHash)).find((one) => one.day === day);

    await store.putApiKeyUsage(
      ApiKeyUsage.parse({
        key_hash: keyHash,
        day,
        calls: (existing?.calls ?? 0) + 1,
        reports: (existing?.reports ?? 0) + (outcome === "report" ? 1 : 0),
        refused: (existing?.refused ?? 0) + (outcome === "refused" ? 1 : 0),
        failed: (existing?.failed ?? 0) + (outcome === "failed" ? 1 : 0),
        standard: (existing?.standard ?? 0) + (kind === "standard" ? 1 : 0),
        deep: (existing?.deep ?? 0) + (kind === "deep" ? 1 : 0),
        last_at: now.toISOString(),
      }),
    );
  } catch {
    /* Reporting is not the product. */
  }
}

/**
 * Decode the engagement id returned by `create_engagement`.
 *
 * The transaction does not carry the newly assigned id in its arguments. The
 * return value is the authoritative source, so the activity index must use it
 * instead of accepting an id supplied by the browser.
 */
export function createdEngagementId(value: unknown): string | null {
  if (typeof value === "bigint" && value >= 0n) return value.toString();
  if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) return String(value);
  return null;
}

/**
 * The entries that belong to the network being read, and only those.
 *
 * An engagement id is unique within one network and one deployment of the
 * contract, while this index is keyed by the id alone. After the move to
 * mainnet, testnet entries from August sat under the same numbers as the
 * mainnet engagements that replaced them, and were drawn with the current
 * network's explorer — publishing links to transactions that are not there.
 *
 * An entry with no network recorded is withheld rather than assumed to be
 * current, because that assumption is the defect itself. Withheld, the page
 * says nothing is indexed yet, which is true and harmless. Assumed, it prints
 * a real transaction hash beside a link that resolves to nothing and invites
 * a reader to trust both. `scripts/backfill-activity-network.mjs` resolves
 * the unstamped ones against the chain, after which they return on their own.
 */
export function entriesOnNetwork<T extends { network?: "testnet" | "mainnet" }>(
  entries: readonly T[],
  network: "testnet" | "mainnet",
): T[] {
  return entries.filter((entry) => entry.network === network);
}

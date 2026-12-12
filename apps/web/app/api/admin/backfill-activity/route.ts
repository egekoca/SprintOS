import { NextResponse } from "next/server";
import { ActivityLog, type ActivityEntry } from "@sprintos/schemas";
import { StoreUnavailableError, store } from "@/lib/store";

/**
 * Stamp each stored settlement entry with the network it was read from.
 *
 * `ActivityEntry` gained a `network` field after this deployment had already
 * moved from testnet to mainnet. Entries written before that carry none, and
 * because the log is keyed by engagement id alone — an id that is only unique
 * within one network and one deployment of the contract — August's testnet
 * entries sit under the same numbers as the mainnet engagements that replaced
 * them. Rendered with the current network's explorer, they published links to
 * transactions that are not there.
 *
 * `/api/activity` now withholds any entry whose network is unknown, so those
 * pages show nothing rather than something false. This restores the true
 * ones: for every unstamped entry it asks both networks' Horizon whether the
 * transaction is there, and writes back the answer. Nothing is inferred from
 * a date, an engagement number or a neighbouring entry.
 *
 * It runs here rather than only as a script because the blob token lives in
 * this deployment's environment and nowhere else. An operator holding the
 * admin secret can finish the migration without first getting a storage
 * credential onto their laptop, which is one fewer secret in one fewer place.
 *
 * Idempotent and bounded: a stamped entry is skipped on the next run, each
 * call resolves at most `limit` entries, and the response says how many are
 * left. Re-run until `remaining` is zero.
 */
export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

const HORIZON = {
  mainnet: "https://horizon.stellar.org",
  testnet: "https://horizon-testnet.stellar.org",
} as const;

/** Entries resolved per call. Two Horizon lookups each, inside one function's lifetime. */
const DEFAULT_LIMIT = 40;

async function existsOn(network: keyof typeof HORIZON, txHash: string): Promise<boolean> {
  const response = await fetch(`${HORIZON[network]}/transactions/${txHash}`, {
    headers: { accept: "application/json" },
    cache: "no-store",
  });

  if (response.status === 200) return true;
  if (response.status === 404) return false;

  throw new Error(`${network} answered HTTP ${response.status} for ${txHash}`);
}

/** Where a transaction actually is, asked of both networks rather than guessed. */
async function networkOf(txHash: string): Promise<"testnet" | "mainnet" | null> {
  const [onMainnet, onTestnet] = await Promise.all([existsOn("mainnet", txHash), existsOn("testnet", txHash)]);

  if (onMainnet && onTestnet) return null;
  if (onMainnet) return "mainnet";
  if (onTestnet) return "testnet";

  return null;
}

export async function POST(request: Request) {
  const secret = process.env.SPRINTOS_ADMIN_SECRET;

  if (!secret) {
    return NextResponse.json({ error: "This deployment has no admin secret configured." }, { status: 503 });
  }
  if ((request.headers.get("authorization") ?? "") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "Unauthorized." }, { status: 401 });
  }

  const asked = new URL(request.url).searchParams;
  const write = asked.get("write") === "true";
  const limit = Math.min(Math.max(Number(asked.get("limit")) || DEFAULT_LIMIT, 1), 200);

  try {
    const ids = await store.listActivityEngagementIds();
    const stamped: Array<{ engagement_id: string; tx_hash: string; action: string; network: string }> = [];
    const unresolved: Array<{ engagement_id: string; tx_hash: string }> = [];

    let alreadyStamped = 0;
    let remaining = 0;
    let budget = limit;

    for (const id of ids) {
      const log = await store.getActivity(id);
      if (log === null) continue;

      const entries: ActivityEntry[] = [];
      let changed = false;

      for (const entry of log.entries) {
        if (entry.network !== undefined) {
          alreadyStamped += 1;
          entries.push(entry);
          continue;
        }

        if (budget <= 0) {
          remaining += 1;
          entries.push(entry);
          continue;
        }

        budget -= 1;

        const network = await networkOf(entry.tx_hash);

        if (network === null) {
          /* On neither network, or somehow on both. Left exactly as it is:
             this endpoint records a fact it can check, it does not delete
             history it cannot explain. */
          unresolved.push({ engagement_id: id, tx_hash: entry.tx_hash });
          entries.push(entry);
          continue;
        }

        stamped.push({ engagement_id: id, tx_hash: entry.tx_hash, action: entry.action, network });
        entries.push({ ...entry, network });
        changed = true;
      }

      if (changed && write) {
        await store.putActivity(ActivityLog.parse({ ...log, entries }));
      }
    }

    return NextResponse.json({
      written: write,
      stamped: stamped.length,
      by_network: {
        mainnet: stamped.filter((one) => one.network === "mainnet").length,
        testnet: stamped.filter((one) => one.network === "testnet").length,
      },
      already_stamped: alreadyStamped,
      unresolved: unresolved.length,
      remaining,
      entries: stamped,
      left_alone: unresolved,
      ...(write ? {} : { note: "Nothing was changed. Call again with ?write=true to apply." }),
    });
  } catch (err) {
    if (err instanceof StoreUnavailableError) {
      return NextResponse.json({ error: err.message }, { status: 503 });
    }
    return NextResponse.json(
      { error: err instanceof Error ? err.message : "The backfill could not run." },
      { status: 500 },
    );
  }
}

#!/usr/bin/env node
/**
 * Stamp each stored settlement-log entry with the network it came from.
 *
 * `ActivityEntry` gained a `network` field after the deployment had already
 * moved from testnet to mainnet. Entries written before that carry no
 * network, and because an engagement id is only unique within one network and
 * one deployment of the contract, testnet entries from August sit under the
 * same numbers as the mainnet engagements that replaced them. Rendered with
 * the current network's explorer, they published links to transactions that
 * do not exist there.
 *
 * The API now withholds any entry whose network is unknown, so those pages
 * show nothing rather than something false. This restores the true ones: for
 * every unstamped entry it asks both networks' Horizon whether the
 * transaction is there, and writes the answer back. Nothing is inferred from
 * a date, an engagement number or a neighbouring entry.
 *
 * Reads and writes the same Vercel Blob store the app uses:
 *
 *   BLOB_READ_WRITE_TOKEN=... node scripts/backfill-activity-network.mjs
 *   BLOB_READ_WRITE_TOKEN=... node scripts/backfill-activity-network.mjs --write
 *
 * It reports without changing anything unless `--write` is passed. An entry
 * found on neither network, or somehow on both, is reported and left exactly
 * as it is — this script's job is to record a fact it can check, not to
 * delete history it cannot explain.
 */

import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";

/*
  `@vercel/blob` belongs to apps/web, not to the repository root, and ESM
  resolves a bare specifier from the importing file's own location — so a
  plain import here fails with ERR_MODULE_NOT_FOUND however the script is
  invoked. Resolving it against the web app's package.json is the honest
  fix: this script talks to that app's store, so it should borrow that app's
  copy rather than the root growing a duplicate dependency for one script.
*/
const fromWebApp = createRequire(new URL("../apps/web/package.json", import.meta.url));
const { list, put } = await import(pathToFileURL(fromWebApp.resolve("@vercel/blob")).href);

const WRITE = process.argv.includes("--write");

const HORIZON = {
  mainnet: "https://horizon.stellar.org",
  testnet: "https://horizon-testnet.stellar.org",
};

/** Whether a transaction hash is on a network, asked of that network itself. */
async function existsOn(network, txHash) {
  const response = await fetch(`${HORIZON[network]}/transactions/${txHash}`, {
    headers: { accept: "application/json" },
  });

  if (response.status === 200) return true;
  if (response.status === 404) return false;

  throw new Error(`${network} answered HTTP ${response.status} for ${txHash}`);
}

async function networkOf(txHash) {
  const [onMainnet, onTestnet] = await Promise.all([
    existsOn("mainnet", txHash),
    existsOn("testnet", txHash),
  ]);

  if (onMainnet && onTestnet) return { network: null, why: "found on both networks" };
  if (onMainnet) return { network: "mainnet" };
  if (onTestnet) return { network: "testnet" };

  return { network: null, why: "found on neither network" };
}

async function everyActivityBlob() {
  const found = [];
  let cursor;

  do {
    const page = await list({ prefix: "activity/", limit: 1000, cursor });
    found.push(...page.blobs);
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);

  return found;
}

async function main() {
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    console.error("BLOB_READ_WRITE_TOKEN is not set. This script reads and writes the live store.");
    process.exit(1);
  }

  const blobs = await everyActivityBlob();
  console.log(`${blobs.length} activity ${blobs.length === 1 ? "entry" : "entries"} in the store\n`);

  const tally = { stamped: {}, already: 0, unresolved: 0, unreadable: 0 };

  for (const entry of blobs) {
    let stored;
    try {
      stored = await fetch(entry.url, { cache: "no-store" }).then((r) => r.json());
    } catch (thrown) {
      console.log(`  ?  ${entry.pathname} — could not be read (${thrown.message})`);
      tally.unreadable += 1;
      continue;
    }

    if (stored.network === "mainnet" || stored.network === "testnet") {
      tally.already += 1;
      continue;
    }

    const { network, why } = await networkOf(stored.tx_hash);

    if (network === null) {
      console.log(`  !  ${entry.pathname} — ${why}, left untouched`);
      tally.unresolved += 1;
      continue;
    }

    tally.stamped[network] = (tally.stamped[network] ?? 0) + 1;
    console.log(`  ${WRITE ? "+" : "·"}  ${entry.pathname} — ${stored.action} is on ${network}`);

    if (!WRITE) continue;

    /* Same pathname, same content type, overwrite allowed: this is the entry
       it already was, with one fact added. */
    /* Byte for byte how `writeBlobDoc` writes every other document, trailing
       newline included, so a backfilled row is indistinguishable from one the
       app wrote itself. */
    await put(entry.pathname, `${JSON.stringify({ ...stored, network }, null, 2)}\n`, {
      access: "public",
      contentType: "application/json",
      addRandomSuffix: false,
      allowOverwrite: true,
    });
  }

  const stamped = Object.entries(tally.stamped)
    .map(([network, count]) => `${count} ${network}`)
    .join(", ");

  console.log(
    `\n${WRITE ? "Written" : "Would stamp"}: ${stamped || "nothing"}` +
      `\nAlready stamped: ${tally.already}` +
      `\nUnresolved: ${tally.unresolved}` +
      `\nUnreadable: ${tally.unreadable}`,
  );

  if (!WRITE) console.log("\nNothing was changed. Pass --write to apply.");
}

try {
  await main();
} catch (thrown) {
  /* A stack trace from inside the blob client answers a question nobody
     asked. What an operator needs is which step refused them. */
  const why = thrown instanceof Error ? thrown.message : String(thrown);

  console.error(`\nThe backfill stopped: ${why}`);

  if (/access denied|unauthorized|token/i.test(why)) {
    console.error(
      "That reads like the token. BLOB_READ_WRITE_TOKEN must be the one this\n" +
        "deployment's store uses — `vercel env pull` from the production\n" +
        "environment, not a preview one.",
    );
  }

  process.exit(1);
}

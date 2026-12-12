import { test } from "node:test";
import assert from "node:assert/strict";
import { createdEngagementId, entriesOnNetwork } from "./activity.ts";

test("creation activity uses the contract return value", () => {
  assert.equal(createdEngagementId(42n), "42");
  assert.equal(createdEngagementId(0n), "0");
});

test("invalid creation return values cannot become activity keys", () => {
  assert.equal(createdEngagementId(-1n), null);
  assert.equal(createdEngagementId(-1), null);
  assert.equal(createdEngagementId(Number.MAX_SAFE_INTEGER + 1), null);
  assert.equal(createdEngagementId("42"), null);
  assert.equal(createdEngagementId(undefined), null);
});

/* The settlement log is published as evidence, so an entry it shows has to be
   one a reader can follow to the explorer and find. */

test("a settlement log shows only the network it is being read on", () => {
  const entries = [
    { tx_hash: "a", network: "mainnet" as const },
    { tx_hash: "b", network: "testnet" as const },
    { tx_hash: "c", network: "mainnet" as const },
  ];

  assert.deepEqual(
    entriesOnNetwork(entries, "mainnet").map((entry) => entry.tx_hash),
    ["a", "c"],
  );
  assert.deepEqual(
    entriesOnNetwork(entries, "testnet").map((entry) => entry.tx_hash),
    ["b"],
  );
});

test("an entry that does not say which network it came from is withheld, not assumed to be current", () => {
  /* This is the whole defect in one assertion. Before the network was
     recorded, August's testnet transactions sat under the same engagement
     numbers as the mainnet engagements that replaced them, and were drawn
     with mainnet explorer links that resolve to nothing. Treating an
     unstamped entry as current is what published those links. */
  const entries = [{ tx_hash: "legacy" }, { tx_hash: "known", network: "mainnet" as const }];

  assert.deepEqual(
    entriesOnNetwork(entries, "mainnet").map((entry) => entry.tx_hash),
    ["known"],
  );
  assert.deepEqual(entriesOnNetwork(entries, "testnet"), []);
});

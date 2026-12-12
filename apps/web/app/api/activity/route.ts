import { NextResponse } from "next/server";
import { Address, type FeeBumpTransaction, Transaction, TransactionBuilder, rpc, scValToNative, type xdr } from "@stellar/stellar-sdk";
import { type ActivityAction, ActivityEntry } from "@sprintos/schemas";
import type { ActivityEntry as ActivityEntryValue } from "@sprintos/schemas";
import { NETWORK, NETWORK_MODE, SETTLEMENT_CONTRACT_ID } from "@/lib/stellar/config";
import { StoreUnavailableError, appendActivity, store, validateEngagementId } from "@/lib/store";
import { createdEngagementId, entriesOnNetwork } from "@/lib/activity";
import { takeRateLimit } from "@/lib/rate-limit";
import { isSameOrigin, requestBodyIsTooLarge, requestClientKey } from "@/lib/request-security";

/**
 * The settlement transaction index.
 *
 * The contract records milestone state but not the transaction that produced
 * it, and the Statement of Work asks the interface to show transaction hashes
 * and explorer links. This route keeps that index — and refuses to take the
 * client's word for any of it.
 *
 * Everything that matters is read back from the network: the transaction must
 * exist, must have succeeded, must have invoked *this* settlement contract, and
 * the action, the signer and the milestone it refers to are decoded from the
 * envelope rather than accepted from the caller. A hostile POST can therefore
 * add nothing that did not really happen on chain.
 */
export const runtime = "nodejs";

const server = () =>
  new rpc.Server(NETWORK.rpcUrl, { allowHttp: NETWORK.rpcUrl.startsWith("http://") });

/** Contract method name to the word the log uses. */
const ACTIONS: Record<string, ActivityAction> = {
  create_engagement: "created",
  fund: "funded",
  submit_evidence: "evidence_submitted",
  approve: "approved",
  hold: "held",
  release: "released",
  claim: "claimed",
  refund: "refunded",
};

interface OnChainCall {
  method: string;
  contractId: string;
  args: unknown[];
  source: string;
}

/** Pull the single contract invocation out of a confirmed transaction. */
function readInvocation(envelopeXdr: string): OnChainCall | null {
  let tx: Transaction | FeeBumpTransaction;
  try {
    tx = TransactionBuilder.fromXDR(envelopeXdr, NETWORK.passphrase);
  } catch {
    return null;
  }
  /* A fee-bump wrapper carries no operations of its own; the settlement app
     never builds one, so anything that is not a plain transaction is refused. */
  if (!(tx instanceof Transaction) || tx.operations.length !== 1) return null;
  const op = tx.operations[0];
  if (op?.type !== "invokeHostFunction") return null;

  let invoke: xdr.InvokeContractArgs;
  try {
    invoke = op.func.invokeContract();
  } catch {
    return null;
  }

  return {
    method: invoke.functionName().toString(),
    contractId: Address.fromScAddress(invoke.contractAddress()).toString(),
    args: invoke.args().map((arg: xdr.ScVal) => {
      try {
        return scValToNative(arg);
      } catch {
        return undefined;
      }
    }),
    source: tx.source,
  };
}

export async function GET(request: Request) {
  const engagementId = new URL(request.url).searchParams.get("engagement_id");
  if (!engagementId) {
    return NextResponse.json({ error: "Send the engagement id." }, { status: 400 });
  }
  try {
    validateEngagementId(engagementId);
  } catch {
    return NextResponse.json({ error: "Invalid engagement id." }, { status: 400 });
  }
  try {
    const log = await store.getActivity(engagementId);

    /* Only this network's entries. An engagement id is unique within one
       network and one deployment of the contract, and this index is keyed by
       the id alone, so entries recorded before the move to mainnet sit under
       the same numbers as the mainnet engagements that replaced them.
       Rendering those with the current network's explorer published links to
       transactions that do not exist there.

       Entries with no network at all are withheld for the same reason: they
       predate the field, so which network they came from is exactly what is
       unknown, and guessing is what produced the broken links. Withheld, the
       page says plainly that nothing is indexed yet; assumed, it publishes a
       dead link next to a real transaction hash and asks a reader to trust
       both equally. `scripts/backfill-activity-network.mjs` resolves them
       against the chain and stamps them, after which they return. */
    const entries = entriesOnNetwork(log?.entries ?? [], NETWORK_MODE);

    return NextResponse.json({ entries });
  } catch (error) {
    if (error instanceof StoreUnavailableError) {
      return NextResponse.json({ error: error.message }, { status: 503 });
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "The transaction could not be recorded." },
      { status: 400 },
    );
  }
}

export async function POST(request: Request) {
  if (!isSameOrigin(request)) {
    return NextResponse.json({ error: "Cross-origin writes are not allowed." }, { status: 403 });
  }
  if (requestBodyIsTooLarge(request)) {
    return NextResponse.json({ error: "Request body is too large." }, { status: 413 });
  }
  if (!takeRateLimit(`activity:${requestClientKey(request)}`, 60).allowed) {
    return NextResponse.json({ error: "Too many writes. Try again later." }, { status: 429 });
  }

  let body: { tx_hash?: unknown; engagement_id?: unknown };
  try {
    body = (await request.json()) as typeof body;
  } catch {
    return NextResponse.json({ error: "Expected a JSON body." }, { status: 400 });
  }

  const txHash = typeof body.tx_hash === "string" ? body.tx_hash.toLowerCase() : "";
  if (!/^[0-9a-f]{64}$/.test(txHash)) {
    return NextResponse.json({ error: "Expected a 32-byte hexadecimal transaction hash." }, { status: 400 });
  }

  let confirmed: rpc.Api.GetTransactionResponse;
  try {
    confirmed = await server().getTransaction(txHash);
  } catch {
    return NextResponse.json({ error: "The network could not be reached." }, { status: 503 });
  }
  if (confirmed.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    return NextResponse.json(
      { error: "Only a confirmed, successful transaction can be recorded." },
      { status: 409 },
    );
  }

  const call = readInvocation(confirmed.envelopeXdr.toXDR("base64"));
  if (!call) {
    return NextResponse.json({ error: "That transaction is not a contract invocation." }, { status: 409 });
  }
  if (call.contractId !== SETTLEMENT_CONTRACT_ID) {
    return NextResponse.json({ error: "That transaction did not call this settlement contract." }, { status: 409 });
  }

  const action = ACTIONS[call.method];
  if (!action) {
    return NextResponse.json({ error: "That contract call does not change settlement state." }, { status: 409 });
  }

  /* Every method but creation carries its engagement id, and the milestone
     methods carry the index too, so both are read from the ledger rather than
     from the caller. Creation returns its id instead of taking one, so decode
     that return value. Accepting the browser's copy here would let a valid
     creation transaction be attached to an unrelated public engagement page.
     approve/hold/release name their caller as the *first* argument (so the
     contract can check who is calling without Soroban support for "one of
     these addresses") — their id and milestone index sit one position later
     than every other method's. */
  const CALLER_FIRST_ACTIONS = new Set(["approved", "held", "released"]);
  const [idArg, idxArg] = CALLER_FIRST_ACTIONS.has(action) ? call.args.slice(1) : call.args;
  const returnedId = action === "created"
    ? createdEngagementId(confirmed.returnValue ? scValToNative(confirmed.returnValue) : null)
    : null;
  const engagementId = action === "created"
    ? returnedId ?? ""
    : typeof idArg === "bigint"
      ? idArg.toString()
      : "";
  if (action === "created" && !returnedId) {
    return NextResponse.json({ error: "The creation transaction did not return an engagement id." }, { status: 409 });
  }
  if (action === "created" && body.engagement_id !== undefined && body.engagement_id !== engagementId) {
    return NextResponse.json({ error: "The supplied engagement id does not match the ledger result." }, { status: 409 });
  }
  const milestoneIdx =
    action !== "created" && action !== "funded" && typeof idxArg === "number" ? idxArg : undefined;

  /* submit_evidence's third argument is the evidence hash bytes. Decoding it
     here — from the confirmed transaction, not from the browser's POST body —
     is what lets the evidence version history (see evidence-versions.ts) be
     read later without a separate, independently-trustable store for it. */
  const thirdArg = call.args[2];
  const evidenceHash =
    action === "evidence_submitted" && thirdArg instanceof Uint8Array
      ? Buffer.from(thirdArg).toString("hex")
      : undefined;

  let entry: ActivityEntryValue;
  try {
    validateEngagementId(engagementId);
    entry = ActivityEntry.parse({
      engagement_id: engagementId,
      ...(milestoneIdx === undefined ? {} : { milestone_idx: milestoneIdx }),
      action,
      tx_hash: txHash,
      actor: call.source,
      /* The network this was read back from, recorded rather than inferred
         later. Everything above was decoded from a transaction this
         deployment fetched itself, so this is the one moment where which
         network it came from is known for certain. */
      network: NETWORK_MODE,
      /* The ledger's own timestamp, not the browser's clock. */
      at: new Date(confirmed.createdAt * 1000).toISOString(),
      ...(evidenceHash ? { evidence_hash: evidenceHash } : {}),
    });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "The transaction could not be recorded." },
      { status: 400 },
    );
  }

  try {
    const log = await appendActivity(entry);
    return NextResponse.json({ entries: log.entries });
  } catch (error) {
    if (error instanceof StoreUnavailableError) {
      return NextResponse.json({ error: error.message }, { status: 503 });
    }
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "The transaction could not be recorded." },
      { status: 500 },
    );
  }
}

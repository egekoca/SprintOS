import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join } from "node:path";
import {
  ACTIVITY_SCHEMA_VERSION,
  ActivityLog,
  AdvisoryReport,
  ApprovalPolicy,
  CriteriaDocument,
  EvidenceBundle,
  ReviewerAttestation,
  WalletAccount,
  documentHash,
  ActivityEntry,
} from "@sprintos/schemas";
import { z } from "zod";

/**
 * Content-addressed off-chain document store.
 *
 * Criteria exist before the contract assigns its numeric engagement id, so
 * mutable `engagement-id/index.json` paths are the wrong identity for them.
 * Criteria and evidence are stored by the exact SHA-256 anchored on chain.
 * Different content necessarily gets a different path and cannot overwrite the
 * document a reviewer is meant to verify.
 *
 * Two backends, one key space. The local filesystem is right for development
 * and for a single instance with a persistent volume. A serverless deployment
 * has neither: its filesystem is per-invocation and read-only outside `/tmp`,
 * so a criteria document written during setup would be gone by the time the
 * reviewer opens the milestone — and with it the reviewer's ability to verify
 * the hash and decide at all. Setting `BLOB_READ_WRITE_TOKEN` switches to
 * Vercel Blob, which is durable and shared across instances.
 */

const ROOT = process.env.SPRINTOS_DATA_DIR ?? join(process.cwd(), ".data");
const HASH_RE = /^[0-9a-f]{64}$/;
const ENGAGEMENT_ID_RE = /^(0|[1-9]\d*)$/;

export class StoreUnavailableError extends Error {
  override readonly cause?: unknown;

  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = "StoreUnavailableError";
    this.cause = cause;
  }
}

export function normalizeDocumentHash(value: string): string {
  const hash = value.replace(/^sha256:/, "").toLowerCase();
  if (!HASH_RE.test(hash)) throw new Error("Expected a 32-byte hexadecimal document hash.");
  return hash;
}

export function validateEngagementId(engagementId: string): void {
  if (!ENGAGEMENT_ID_RE.test(engagementId)) throw new Error("Invalid engagement id.");
}

export function validateEngagementKey(engagementId: string, idx: number): void {
  validateEngagementId(engagementId);
  if (!Number.isInteger(idx) || idx < 0 || idx > 2) throw new Error("Invalid milestone index.");
}

/**
 * The key for a document, identical in both backends.
 *
 * Every segment is validated before it is joined, so a key can never escape its
 * prefix — as a path on disk or as a blob pathname.
 */
function documentKey(kind: "criteria" | "evidence", hash: string): string {
  return `${kind}/${normalizeDocumentHash(hash)}.json`;
}

function reportKey(engagementId: string, idx: number, evidenceHash: string): string {
  validateEngagementKey(engagementId, idx);
  return `reports/${engagementId}-${idx}-${normalizeDocumentHash(evidenceHash)}.json`;
}

function projectKey(engagementId: string): string {
  validateEngagementId(engagementId);
  return `data/projects/${engagementId}.json`;
}

/* Criteria, evidence and reports are named by their own content. Activity
   entries are named by their transaction hash, so concurrent serverless writes
   cannot overwrite one another. */
function activityKey(engagementId: string): string {
  validateEngagementId(engagementId);
  return `activity/${engagementId}.json`;
}

function activityEntryKey(engagementId: string, txHash: string): string {
  validateEngagementId(engagementId);
  if (!/^[0-9a-f]{64}$/.test(txHash)) throw new Error("Invalid activity transaction hash.");
  return `activity/${engagementId}/${txHash}.json`;
}

const STELLAR_ADDRESS_RE = /^G[A-Z2-7]{55}$/;

function validateAddress(address: string): void {
  if (!STELLAR_ADDRESS_RE.test(address)) throw new Error("Invalid Stellar account id.");
}

/** The wallet-based account: plan, Free usage window, Plus activation. */
function accountKey(address: string): string {
  validateAddress(address);
  return `accounts/${address}.json`;
}

/** The multi-reviewer approval threshold a sponsor set for one engagement. */
function policyKey(engagementId: string): string {
  validateEngagementId(engagementId);
  return `policy/${engagementId}.json`;
}

function apiKeyKey(keyHash: string): string {
  if (!/^[0-9a-f]{64}$/.test(keyHash)) throw new Error("Invalid API key hash.");
  return `api-keys/${keyHash}.json`;
}

const API_KEY_PREFIX = "api-keys";

function usagePrefix(keyHash: string): string {
  if (!/^[0-9a-f]{64}$/.test(keyHash)) throw new Error("Invalid API key hash.");
  return `api-key-usage/${keyHash}`;
}

function usageKey(keyHash: string, day: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error("Invalid usage day.");
  return `${usagePrefix(keyHash)}/${day}.json`;
}

/**
 * Reviewer attestations, scoped to the exact evidence version they judge.
 *
 * One file per reviewer per version, so a reviewer who changes their mind
 * overwrites their own prior attestation rather than piling up duplicates,
 * and listing the directory is exactly the set to tally.
 */
function attestationPrefix(engagementId: string, milestoneIdx: number, evidenceHash: string): string {
  validateEngagementKey(engagementId, milestoneIdx);
  return `attestations/${engagementId}/${milestoneIdx}/${normalizeDocumentHash(evidenceHash).slice(0, 16)}`;
}

function attestationKey(
  engagementId: string,
  milestoneIdx: number,
  evidenceHash: string,
  reviewer: string,
): string {
  validateAddress(reviewer);
  return `${attestationPrefix(engagementId, milestoneIdx, evidenceHash)}/${reviewer}.json`;
}

function sortActivityEntries(entries: readonly ActivityEntry[]): ActivityEntry[] {
  return [...entries].sort((a, b) => a.at.localeCompare(b.at) || a.tx_hash.localeCompare(b.tx_hash));
}

/**
 * The repository an engagement's milestones are judged against.
 *
 * The contract does not record it, and it should not — a repository URL is not
 * a term of the agreement, and pinning one on chain would fix something that
 * legitimately moves. But the sponsor names it when they set the engagement up,
 * so there is no reason to ask them a second time.
 */
export const Project = z.object({
  engagement_id: z.string().regex(/^(0|[1-9]\d*)$/),
  repository: z.string().url().max(200),
});
export type Project = z.infer<typeof Project>;

/**
 * A public Review API key, stored by its own hash so a leaked document store
 * never hands out a usable secret — the same reasoning session tokens get
 * hashed for. `key` itself is generated once, shown to the issuer, and never
 * written down anywhere after that.
 */
export const ApiKeyRecord = z.object({
  key_hash: z.string().regex(/^[0-9a-f]{64}$/),
  label: z.string().min(1).max(100),
  created_at: z.iso.datetime(),
  /**
   * Requests per hour for this key alone. A hackathon platform judging a
   * batch of submissions needs a much higher ceiling than a flat default
   * would give it — set deliberately per partner at mint time rather than
   * guessed once for everyone.
   */
  rate_limit_per_hour: z.number().int().min(1).max(10_000).default(20),
});
export type ApiKeyRecord = z.infer<typeof ApiKeyRecord>;

/**
 * One day of one key's traffic, and deliberately nothing else.
 *
 * `docs/REVIEW-API.md` promises that no submission, rubric or evidence link
 * is stored anywhere, and that promise is the reason a partner can point this
 * at private hackathon entries at all. So this counts calls and records when
 * the last one was; it holds no title, no criteria, no links and no report.
 * A day at a time, because "how much has this partner used" is a question
 * about days, and a document per call would make the answer a scan of
 * thousands of objects.
 *
 * Counts can undercount under concurrency: two serverless instances closing
 * the same day's document at the same moment keep one increment. That is the
 * same caveat `takeRateLimit` carries, and the number is a usage report
 * rather than a bill.
 */
export const ApiKeyUsage = z.object({
  key_hash: z.string().regex(/^[0-9a-f]{64}$/),
  /** UTC, so a report does not shift under whoever is reading it. */
  day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** Authenticated calls that reached the route, whatever became of them. */
  calls: z.number().int().min(0).default(0),
  /** Calls that returned a report. */
  reports: z.number().int().min(0).default(0),
  /** Refused by us: rate limit, too many in flight, a body that did not parse. */
  refused: z.number().int().min(0).default(0),
  /** Failed on our side: no advisory service, a report that would not validate, an error. */
  failed: z.number().int().min(0).default(0),
  standard: z.number().int().min(0).default(0),
  deep: z.number().int().min(0).default(0),
  last_at: z.iso.datetime(),
});
export type ApiKeyUsage = z.infer<typeof ApiKeyUsage>;

export interface DocumentStore {
  putProject(project: Project): Promise<void>;
  getProject(engagementId: string): Promise<Project | null>;
  putCriteria(doc: CriteriaDocument): Promise<string>;
  getCriteria(hash: string): Promise<CriteriaDocument | null>;
  putEvidence(doc: EvidenceBundle): Promise<string>;
  getEvidence(hash: string): Promise<EvidenceBundle | null>;
  putReport(report: AdvisoryReport, evidenceHash: string): Promise<void>;
  getReport(engagementId: string, idx: number, evidenceHash: string): Promise<AdvisoryReport | null>;
  putActivity(log: ActivityLog): Promise<void>;
  getActivity(engagementId: string): Promise<ActivityLog | null>;
  putAccount(account: WalletAccount): Promise<void>;
  getAccount(address: string): Promise<WalletAccount | null>;
  putPolicy(policy: ApprovalPolicy): Promise<void>;
  getPolicy(engagementId: string): Promise<ApprovalPolicy | null>;
  putAttestation(attestation: ReviewerAttestation): Promise<void>;
  listAttestations(
    engagementId: string,
    milestoneIdx: number,
    evidenceHash: string,
  ): Promise<ReviewerAttestation[]>;
  putApiKey(record: ApiKeyRecord): Promise<void>;
  getApiKey(keyHash: string): Promise<ApiKeyRecord | null>;
  /** Every key this deployment has issued. Admin-only: the hashes are not secrets, but the list of partners is. */
  listApiKeys(): Promise<ApiKeyRecord[]>;
  putApiKeyUsage(usage: ApiKeyUsage): Promise<void>;
  getApiKeyUsage(keyHash: string, day: string): Promise<ApiKeyUsage | null>;
  listApiKeyUsage(keyHash: string): Promise<ApiKeyUsage[]>;
  /**
   * Every engagement that has a settlement log, for the one-off backfill that
   * stamps each entry with the network it was read from. Not used by any page:
   * the engagement pages ask for the log they need by id.
   */
  listActivityEngagementIds(): Promise<string[]>;
}

function parse<T>(raw: string, schema: z.ZodType<T>): T | null {
  try {
    return schema.parse(JSON.parse(raw));
  } catch {
    // Corrupt or legacy data is unavailable, never trusted through a cast.
    return null;
  }
}

/* ------------------------------------------------------------ filesystem */

async function writeFileDoc(key: string, value: unknown): Promise<void> {
  const file = join(ROOT, key);
  try {
    await mkdir(dirname(file), { recursive: true });
    await writeFile(file, `${JSON.stringify(value, null, 2)}\n`, "utf8");
  } catch (error) {
    if (process.env.VERCEL && !process.env.BLOB_READ_WRITE_TOKEN && !process.env.SPRINTOS_DATA_DIR) {
      throw new StoreUnavailableError(
        "SprintOS needs Vercel Blob on this deployment. Connect a Blob store in Vercel Storage, or set SPRINTOS_DATA_DIR to a persistent volume.",
        error,
      );
    }
    throw error;
  }
}

async function readFileDoc<T>(key: string, schema: z.ZodType<T>): Promise<T | null> {
  const file = join(ROOT, key);
  if (!existsSync(file)) return null;
  try {
    return parse(await readFile(file, "utf8"), schema);
  } catch {
    return null;
  }
}

async function readFileDir<T>(prefix: string, schema: z.ZodType<T>): Promise<T[]> {
  const dir = join(ROOT, prefix);
  if (!existsSync(dir)) return [];
  const names = await readdir(dir);
  const docs = await Promise.all(
    names.filter((name) => name.endsWith(".json")).map((name) => readFileDoc<T>(`${prefix}/${name}`, schema)),
  );
  return docs.filter((doc) => doc !== null) as T[];
}

export const fileStore: DocumentStore = {
  async putProject(project) {
    await writeFileDoc(projectKey(project.engagement_id), project);
  },
  getProject: (engagementId) => readFileDoc(projectKey(engagementId), Project),

  async putCriteria(doc) {
    const hash = documentHash(doc);
    await writeFileDoc(documentKey("criteria", hash), doc);
    return hash;
  },
  getCriteria: (hash) => readFileDoc(documentKey("criteria", hash), CriteriaDocument),

  async putEvidence(doc) {
    const hash = documentHash(doc);
    await writeFileDoc(documentKey("evidence", hash), doc);
    return hash;
  },
  getEvidence: (hash) => readFileDoc(documentKey("evidence", hash), EvidenceBundle),

  async putReport(report, evidenceHash) {
    await writeFileDoc(reportKey(report.engagement_id, report.milestone_idx, evidenceHash), report);
  },
  getReport: (engagementId, idx, evidenceHash) =>
    readFileDoc(reportKey(engagementId, idx, evidenceHash), AdvisoryReport),

  async putActivity(log) {
    await writeFileDoc(activityKey(log.engagement_id), log);
  },
  getActivity: (engagementId) => readFileDoc(activityKey(engagementId), ActivityLog),

  async putAccount(account) {
    await writeFileDoc(accountKey(account.address), account);
  },
  getAccount: (address) => readFileDoc(accountKey(address), WalletAccount),

  async putPolicy(policy) {
    await writeFileDoc(policyKey(policy.engagement_id), policy);
  },
  getPolicy: (engagementId) => readFileDoc(policyKey(engagementId), ApprovalPolicy),

  async putAttestation(attestation) {
    await writeFileDoc(
      attestationKey(attestation.engagement_id, attestation.milestone_idx, attestation.evidence_hash, attestation.reviewer),
      attestation,
    );
  },
  listAttestations: (engagementId, milestoneIdx, evidenceHash) =>
    readFileDir(attestationPrefix(engagementId, milestoneIdx, evidenceHash), ReviewerAttestation),

  async putApiKey(record) {
    await writeFileDoc(apiKeyKey(record.key_hash), record);
  },
  getApiKey: (keyHash) => readFileDoc(apiKeyKey(keyHash), ApiKeyRecord),
  listApiKeys: () => readFileDir(API_KEY_PREFIX, ApiKeyRecord),

  async listActivityEngagementIds() {
    const dir = join(ROOT, "activity");
    if (!existsSync(dir)) return [];
    return (await readdir(dir))
      .filter((name) => name.endsWith(".json"))
      .map((name) => name.slice(0, -".json".length));
  },

  async putApiKeyUsage(usage) {
    await writeFileDoc(usageKey(usage.key_hash, usage.day), usage);
  },
  getApiKeyUsage: (keyHash, day) => readFileDoc(usageKey(keyHash, day), ApiKeyUsage),
  listApiKeyUsage: (keyHash) => readFileDir(usagePrefix(keyHash), ApiKeyUsage),
};

/* ----------------------------------------------------------- vercel blob */

/* Imported lazily so a filesystem deployment never loads the SDK, and so the
   package stays absent from any bundle that does not reach this branch. */
async function blob() {
  return import("@vercel/blob");
}

async function writeBlobDoc(key: string, value: unknown): Promise<void> {
  const { put } = await blob();
  await put(key, `${JSON.stringify(value, null, 2)}\n`, {
    access: "public",
    contentType: "application/json",
    /* The key is the content hash, so the name must survive verbatim and a
       repeated write is the same bytes rather than a conflict. */
    addRandomSuffix: false,
    allowOverwrite: true,
  });
}

async function readBlobDoc<T>(key: string, schema: z.ZodType<T>): Promise<T | null> {
  const { head, BlobNotFoundError } = await blob();
  try {
    const meta = await head(key);
    const response = await fetch(meta.url, { cache: "no-store" });
    if (!response.ok) return null;
    return parse(await response.text(), schema);
  } catch (error) {
    if (error instanceof BlobNotFoundError) return null;
    throw error;
  }
}

export const blobStore: DocumentStore = {
  async putProject(project) {
    await writeBlobDoc(projectKey(project.engagement_id), project);
  },
  getProject: (engagementId) => readBlobDoc(projectKey(engagementId), Project),

  async putCriteria(doc) {
    const hash = documentHash(doc);
    await writeBlobDoc(documentKey("criteria", hash), doc);
    return hash;
  },
  getCriteria: (hash) => readBlobDoc(documentKey("criteria", hash), CriteriaDocument),

  async putEvidence(doc) {
    const hash = documentHash(doc);
    await writeBlobDoc(documentKey("evidence", hash), doc);
    return hash;
  },
  getEvidence: (hash) => readBlobDoc(documentKey("evidence", hash), EvidenceBundle),

  async putReport(report, evidenceHash) {
    await writeBlobDoc(reportKey(report.engagement_id, report.milestone_idx, evidenceHash), report);
  },
  getReport: (engagementId, idx, evidenceHash) =>
    readBlobDoc(reportKey(engagementId, idx, evidenceHash), AdvisoryReport),

  async putActivity(log) {
    /* Each transaction gets its own immutable pathname. Rewriting known entries
       is harmless, while a concurrent append can only add another object. */
    await Promise.all(
      log.entries.map((entry) => writeBlobDoc(activityEntryKey(log.engagement_id, entry.tx_hash), entry)),
    );
  },
  getActivity: (engagementId) => readBlobActivity(engagementId),

  async putAccount(account) {
    await writeBlobDoc(accountKey(account.address), account);
  },
  getAccount: (address) => readBlobDoc(accountKey(address), WalletAccount),

  async putPolicy(policy) {
    await writeBlobDoc(policyKey(policy.engagement_id), policy);
  },
  getPolicy: (engagementId) => readBlobDoc(policyKey(engagementId), ApprovalPolicy),

  async putAttestation(attestation) {
    await writeBlobDoc(
      attestationKey(attestation.engagement_id, attestation.milestone_idx, attestation.evidence_hash, attestation.reviewer),
      attestation,
    );
  },
  listAttestations: (engagementId, milestoneIdx, evidenceHash) =>
    readBlobDir(attestationPrefix(engagementId, milestoneIdx, evidenceHash), ReviewerAttestation),

  async putApiKey(record) {
    await writeBlobDoc(apiKeyKey(record.key_hash), record);
  },
  getApiKey: (keyHash) => readBlobDoc(apiKeyKey(keyHash), ApiKeyRecord),
  listApiKeys: () => readBlobDir(API_KEY_PREFIX, ApiKeyRecord),

  async listActivityEngagementIds() {
    const { list } = await blob();
    const ids = new Set<string>();
    let cursor: string | undefined;

    do {
      const page = await list({ prefix: "activity/", limit: 1_000, ...(cursor ? { cursor } : {}) });

      for (const item of page.blobs) {
        /* `activity/<engagementId>/<txHash>.json` — the id is the segment
           between the prefix and the file. */
        const id = item.pathname.split("/")[1];
        if (id !== undefined && /^(0|[1-9]\d*)$/.test(id)) ids.add(id);
      }

      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);

    return [...ids].sort((a, b) => Number(a) - Number(b));
  },

  async putApiKeyUsage(usage) {
    await writeBlobDoc(usageKey(usage.key_hash, usage.day), usage);
  },
  getApiKeyUsage: (keyHash, day) => readBlobDoc(usageKey(keyHash, day), ApiKeyUsage),
  listApiKeyUsage: (keyHash) => readBlobDir(usagePrefix(keyHash), ApiKeyUsage),
};

async function readBlobDir<T>(prefix: string, schema: z.ZodType<T>): Promise<T[]> {
  const { list } = await blob();
  const docs: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await list({ prefix: `${prefix}/`, limit: 1_000, ...(cursor ? { cursor } : {}) });
    const batch = await Promise.all(
      page.blobs.map(async (item) => {
        const response = await fetch(item.url, { cache: "no-store" });
        if (!response.ok) return null;
        return parse(await response.text(), schema);
      }),
    );
    for (const doc of batch) if (doc !== null) docs.push(doc);
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);
  return docs;
}

async function readBlobActivity(engagementId: string): Promise<ActivityLog | null> {
  validateEngagementId(engagementId);
  const { list } = await blob();
  const entries = new Map<string, ActivityEntry>();
  let cursor: string | undefined;

  do {
    const page = await list({
      prefix: `activity/${engagementId}/`,
      limit: 1_000,
      ...(cursor ? { cursor } : {}),
    });
    await Promise.all(
      page.blobs.map(async (item) => {
        const response = await fetch(item.url, { cache: "no-store" });
        if (!response.ok) return;
        const entry = parse(await response.text(), ActivityEntry);
        if (entry?.engagement_id === engagementId) entries.set(entry.tx_hash, entry);
      }),
    );
    cursor = page.hasMore ? page.cursor : undefined;
  } while (cursor);

  /* Read the pre-append-only format too, so existing deployments migrate on
     their next activity write instead of losing their history. */
  const legacy = await readBlobDoc(activityKey(engagementId), ActivityLog);
  for (const entry of legacy?.entries ?? []) entries.set(entry.tx_hash, entry);

  if (entries.size === 0) return null;
  return ActivityLog.parse({
    schema_version: ACTIVITY_SCHEMA_VERSION,
    engagement_id: engagementId,
    entries: sortActivityEntries([...entries.values()]).slice(-60),
  });
}

/** Which backend this deployment is running on, for the health surface. */
export const storeBackend = process.env.BLOB_READ_WRITE_TOKEN ? "blob" : "file";

export const store: DocumentStore = storeBackend === "blob" ? blobStore : fileStore;

/**
 * Add one settlement transaction to an engagement's log.
 *
 * Idempotent on the transaction hash: the client posts after the ledger has
 * confirmed, and a retry or a second tab must not double the entry. Each new
 * entry is written under its own transaction hash, so concurrent serverless
 * requests cannot overwrite a different entry.
 */
export async function appendActivity(entry: ActivityEntry): Promise<ActivityLog> {
  const existing = await store.getActivity(entry.engagement_id);
  const entries = existing?.entries ?? [];
  if (entries.some((known) => known.tx_hash === entry.tx_hash)) {
    return existing ?? { schema_version: ACTIVITY_SCHEMA_VERSION, engagement_id: entry.engagement_id, entries };
  }
  const merged = new Map(entries.map((known) => [known.tx_hash, known]));
  merged.set(entry.tx_hash, entry);
  const log = ActivityLog.parse({
    schema_version: ACTIVITY_SCHEMA_VERSION,
    engagement_id: entry.engagement_id,
    entries: sortActivityEntries([...merged.values()]).slice(-60),
  });
  await store.putActivity(log);
  return log;
}

export function matchesChainHash(doc: unknown, chainHashHex: string | null): boolean {
  if (!chainHashHex) return false;
  return documentHash(doc) === normalizeDocumentHash(chainHashHex);
}

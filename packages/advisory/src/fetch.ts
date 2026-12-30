import type { EvidenceLink } from "@sprintos/schemas";
import { publicPage } from "./public-page.ts";
import { sensitivePath } from "./redact.ts";
export { isPublicIp } from "./public-page.ts";

/**
 * Retrieval of public evidence.
 *
 * Three hard limits, each one a line in the Statement of Work:
 *
 * - **Public only.** A private or missing resource is reported as
 *   `public: false` and never opened. Use a dedicated public-only token.
 *   Require an explicit public repository response before reading contents.
 * - **Metadata, not code.** Repositories are read through the GitHub REST API —
 *   description, languages, README, commit messages, diff *statistics*. Nothing
 *   is cloned.
 * - **Never executed.** Fetched content is text handed to a language model. No
 *   part of this module runs, builds, or evaluates anything it retrieves.
 */

/** A hard ceiling on what any single source may contribute to the prompt. */
/* Five sources at 6,000 characters was 30,000 characters of prompt for a
   judgement that reads the first page of each. Trimming to 3,500 keeps the part
   that carries the claim — a README's opening, a run record's summary — and
   drops the tail nobody was reading. */
const MAX_CHARS_PER_SOURCE = 3_500;
const MAX_BYTES_PER_RESPONSE = 1_000_000;
const FETCH_TIMEOUT_MS = 10_000;
/** Forty source files, JSON escaped. Larger batches are refused rather than buffered. */
const MAX_BYTES_PER_BATCH = 2_500_000;

export interface FetchedEvidence {
  url: string;
  type: EvidenceLink["type"];
  fetched: boolean;
  public: boolean;
  /** Human-readable digest of the source, capped in length. */
  content: string;
  error?: string;
  /** Repository ref from the initial public metadata read. */
  ref?: string;
}

const USER_AGENT = "SprintOS-Advisory/0.1 (+https://github.com/egekoca/SprintOS)";

function githubHeaders(): Record<string, string> {
  return {
    Accept: "application/vnd.github+json",
    "User-Agent": USER_AGENT,
  };
}

/** Only this fixed API origin can receive the dedicated public-read token. */
async function get(url: string, headers: Record<string, string>): Promise<Response> {
  const target = new URL(url);
  if (target.origin !== "https://api.github.com" || !target.pathname.startsWith("/repos/")) {
    throw new Error("Unexpected GitHub endpoint.");
  }
  const token = process.env.SPRINTOS_GITHUB_PUBLIC_TOKEN?.trim();
  const response = await fetch(url, {
    headers: token ? { ...headers, Authorization: `Bearer ${token}` } : headers,
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    redirect: "error",
    cache: "no-store",
  });
  if (response.status === 429 || response.status === 401 ||
      (response.status === 403 && (response.headers.get("x-ratelimit-remaining") === "0" || response.headers.has("retry-after")))) {
    await response.body?.cancel();
    throw new GitHubUnavailableError("GitHub API access unavailable.");
  }
  return response;
}

export class GitHubUnavailableError extends Error {}

async function readLimitedText(response: Response, limit = MAX_BYTES_PER_RESPONSE): Promise<string> {
  const declared = Number(response.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > limit) {
    await response.body?.cancel();
    throw new Error("The evidence response is too large.");
  }
  if (!response.body) return "";

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let text = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    bytes += value.byteLength;
    if (bytes > limit) {
      await reader.cancel();
      throw new Error("The evidence response is too large.");
    }
    text += decoder.decode(value, { stream: true });
  }
  return text + decoder.decode();
}

/**
 * The slices of GitHub's API this module actually reads.
 *
 * Every field is optional because none of it is guaranteed: the response may be
 * an error body, a shape that changed, or a repository with nothing in it. The
 * module summarizes what it finds and says so when a field is missing, rather
 * than pretending the API is a contract.
 */
interface GitHubRepo {
  full_name?: string;
  description?: string;
  default_branch?: string;
  stargazers_count?: number;
  open_issues_count?: number;
  pushed_at?: string;
}

interface GitHubCommit {
  sha?: string;
  commit?: { message?: string; author?: { name?: string; date?: string } };
  stats?: { additions?: number; deletions?: number };
  files?: Array<{ filename?: string; status?: string }>;
}

interface GitHubPull {
  number?: number;
  title?: string;
  state?: string;
  merged_at?: string | null;
  additions?: number;
  deletions?: number;
  changed_files?: number;
  body?: string | null;
}

async function readJson<T>(response: Response): Promise<T> {
  return JSON.parse(await readLimitedText(response)) as T;
}

function clamp(text: string): string {
  const trimmed = text.replace(/\s+\n/g, "\n").trim();
  return trimmed.length > MAX_CHARS_PER_SOURCE
    ? `${trimmed.slice(0, MAX_CHARS_PER_SOURCE)}\n…[truncated]`
    : trimmed;
}

interface GitHubTarget {
  owner: string;
  repo: string;
  kind: "repo" | "commit" | "pull" | "file" | "dir" | "other";
  ref?: string;
  /** Path within the repository, for `file` and `dir` targets. */
  path?: string;
}

/**
 * Work out what a GitHub link is actually pointing at.
 *
 * `blob` and `tree` matter more than they look. When a builder opens a file on
 * github.com and copies the address bar — which is what anybody does — they get
 * a `blob` URL. Treating that as "some repository" and summarizing the
 * repository instead used to hand the model five lines of star counts in place
 * of the source file it was asked to check, and every criterion came back
 * `cannot_verify`. The most natural way to submit evidence was the one that
 * worked worst.
 */
export function parseGitHubUrl(url: string): GitHubTarget | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.hostname !== "github.com" && u.hostname !== "www.github.com") return null;

  let parts: string[];
  try {
    parts = u.pathname.split("/").filter(Boolean).map((part) => decodeURIComponent(part));
  } catch {
    return null;
  }
  if (parts.some((p) => /[\\/\p{Cc}]/u.test(p) || p === "." || p === "..")) return null;
  const [owner, rawRepo, section, ref, ...rest] = parts;
  const repo = rawRepo?.replace(/\.git$/i, "");
  if (!owner || !repo || !/^[\w.-]+$/.test(owner) || !/^[\w.-]+$/.test(repo) || repo === "." || repo === "..") return null;

  if (!section) return { owner, repo, kind: "repo" };
  if (section === "commit" && ref) return { owner, repo, kind: "commit", ref };
  if (section === "pull" && ref) return { owner, repo, kind: "pull", ref };

  /* `blob`/`tree` are `<section>/<ref>/<path…>`. A tree URL with no path left
     is the repository root on a branch, which is just the repository. */
  if ((section === "blob" || section === "tree") && ref) {
    const path = rest.join("/");
    if (!path) return { owner, repo, kind: "repo", ref };
    return { owner, repo, kind: section === "blob" ? "file" : "dir", ref, path };
  }

  return { owner, repo, kind: "other" };
}

/**
 * Refuse anything that is not publicly readable.
 *
 * GitHub answers 404 for private repositories the caller cannot see, so both
 * the explicit `private` flag and a 404 mean the same thing to us: do not look.
 */
function privacyVerdict(status: number, body?: { private?: boolean }): { ok: boolean; reason?: string } {
  if (status === 404) {
    return { ok: false, reason: "Not found, or private. Private sources are never opened." };
  }
  if (status === 403) return { ok: false, reason: "Access refused by GitHub (rate limit or permissions)." };
  if (!String(status).startsWith("2")) return { ok: false, reason: `GitHub returned HTTP ${status}.` };
  if (body?.private !== false) return { ok: false, reason: "Repository is private. Private sources are never opened." };
  return { ok: true };
}

/** How many directory entries are worth listing before it stops being evidence. */
const MAX_DIR_ENTRIES = 60;

/** Percent-encode each path segment, leaving the separators alone. */
function encodePath(path: string): string {
  return path.split("/").map(encodeURIComponent).join("/");
}

/* The contents API hands back raw bytes for any file, so an image or a wasm
   blob arrives as mojibake. Passing that to the model wastes the budget and
   tells it nothing. */
function looksBinary(text: string): boolean {
  const sample = text.slice(0, 1000);
  if (sample.includes("\u0000")) return true;
  const weird = sample.replace(/[\t\n\r\x20-\x7E\u00A0-\uFFFD]/g, "").length;
  return weird / Math.max(sample.length, 1) > 0.1;
}

/** For callers that only need metadata. Deep review reuses the initial metadata read. */
export async function fetchDefaultBranch(owner: string, repo: string): Promise<string | null> {
  const res = await get(`https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`, githubHeaders());
  if (!res.ok) return null;
  const body = await readJson<GitHubRepo & { private?: boolean }>(res);
  return body.private === false ? body.default_branch ?? null : null;
}

export interface GitHubTreeEntry {
  path: string;
  /** `commit` is a submodule pointer, not a file — never read its content. */
  type: "blob" | "tree" | "commit";
  size?: number;
}

export interface GitHubTreeResult {
  entries: GitHubTreeEntry[];
  /** GitHub refused to list the whole tree because the repository is too large. */
  truncated: boolean;
}

/** The full recursive file listing at a ref — names and sizes, no content. */
export async function fetchGitHubTree(owner: string, repo: string, ref: string): Promise<GitHubTreeResult> {
  const res = await get(
    `https://api.github.com/repos/${owner}/${repo}/git/trees/${encodeURIComponent(ref)}?recursive=1`,
    githubHeaders(),
  );
  if (!res.ok) return { entries: [], truncated: false };
  const body = await readJson<{ tree?: Array<{ path?: string; type?: string; size?: number }>; truncated?: boolean }>(res);
  const entries: GitHubTreeEntry[] = [];
  for (const entry of body.tree ?? []) {
    if (typeof entry.path !== "string") continue;
    if (entry.type !== "blob" && entry.type !== "tree" && entry.type !== "commit") continue;
    entries.push({ path: entry.path, type: entry.type, size: entry.size });
  }
  return { entries, truncated: Boolean(body.truncated) };
}

/**
 * One file's raw content at a ref, read and nothing else — not parsed, not
 * imported, not executed. Returns `null` for anything unreadable or that
 * looks binary, so a caller treats "could not read this one" the same way
 * the rest of this module already does: a gap to report, not a crash.
 */
export async function fetchGitHubFile(
  owner: string,
  repo: string,
  path: string,
  ref: string,
  maxChars: number,
): Promise<string | null> {
  try {
    const res = await get(
      `https://api.github.com/repos/${owner}/${repo}/contents/${encodePath(path)}?ref=${encodeURIComponent(ref)}`,
      { ...githubHeaders(), Accept: "application/vnd.github.raw" },
    );
    if (!res.ok) return null;
    const text = await readLimitedText(res);
    if (looksBinary(text) || !text.trim()) return null;
    return text.length > maxChars ? `${text.slice(0, maxChars)}\n…[truncated]` : text;
  } catch (err) {
    if (err instanceof GitHubUnavailableError) throw err;
    return null;
  }
}

/**
 * Many files in one request, as text. GitHub answers a query that names the
 * blobs. Nothing is cloned or unpacked, and a repository that is not explicitly
 * public yields nothing. Paths travel as variables, never inside the query.
 *
 * Returns null when the batch could not be read, so the caller can fall back.
 */
export async function fetchGitHubFiles(
  owner: string, repo: string, ref: string, paths: readonly string[], deadline: number,
): Promise<Map<string, string> | null> {
  const token = process.env.SPRINTOS_GITHUB_PUBLIC_TOKEN?.trim();
  const wait = Math.min(FETCH_TIMEOUT_MS * 2, deadline - Date.now());
  if (!token || wait <= 0) return null;
  const names = paths.map((_, i) => `$e${i}:String!`).join(",");
  const blobs = paths.map((_, i) => `f${i}:object(expression:$e${i}){...on Blob{text isBinary isTruncated}}`).join(" ");
  try {
    const response = await fetch("https://api.github.com/graphql", {
      method: "POST", redirect: "error", cache: "no-store", signal: AbortSignal.timeout(wait),
      headers: { ...githubHeaders(), "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        query: `query($owner:String!,$repo:String!,${names}){repository(owner:$owner,name:$repo){isPrivate ${blobs}}}`,
        variables: { owner, repo, ...Object.fromEntries(paths.map((path, i) => [`e${i}`, `${ref}:${path}`])) },
      }),
    });
    if ([401, 403, 429].includes(response.status)) {
      await response.body?.cancel();
      throw new GitHubUnavailableError("GitHub API access unavailable.");
    }
    if (!response.ok) return null;
    const body = JSON.parse(await readLimitedText(response, MAX_BYTES_PER_BATCH)) as {
      data?: { repository?: Record<string, unknown> | null };
      errors?: Array<{ type?: string }>;
    };
    if (body.errors?.some((error) => error.type === "RATE_LIMITED")) {
      throw new GitHubUnavailableError("GitHub API access unavailable.");
    }
    const repository = body.data?.repository;
    if (repository?.isPrivate !== false) return null;
    const out = new Map<string, string>();
    paths.forEach((path, i) => {
      const blob = repository[`f${i}`] as { text?: string | null; isBinary?: boolean; isTruncated?: boolean } | null;
      if (typeof blob?.text !== "string" || blob.isBinary || blob.isTruncated) return;
      if (blob.text.trim() && !looksBinary(blob.text)) out.set(path, blob.text);
    });
    return out;
  } catch (err) {
    if (err instanceof GitHubUnavailableError) throw err;
    return null;
  }
}

async function fetchGitHub(link: EvidenceLink, target: GitHubTarget): Promise<FetchedEvidence> {
  const base = { url: link.url, type: link.type };
  const headers = githubHeaders();
  const api = `https://api.github.com/repos/${target.owner}/${target.repo}`;

  const repoRes = await get(api, headers);
  const repoBody = repoRes.ok ? await readJson<GitHubRepo & { private?: boolean }>(repoRes) : undefined;
  const verdict = privacyVerdict(repoRes.status, repoBody);
  if (!verdict.ok) {
    return { ...base, fetched: false, public: false, content: "", error: verdict.reason };
  }

  const lines: string[] = [
    `Repository: ${repoBody?.full_name}`,
    `Description: ${repoBody?.description ?? "(none)"}`,
    `Default branch: ${repoBody?.default_branch}`,
    `Stars: ${repoBody?.stargazers_count} · Open issues: ${repoBody?.open_issues_count}`,
    `Last pushed: ${repoBody?.pushed_at}`,
  ];

  if (target.kind === "repo") {
    const ref = target.ref ?? repoBody?.default_branch ?? "HEAD";
    const readme = await get(`${api}/readme?ref=${encodeURIComponent(ref)}`, { ...headers, Accept: "application/vnd.github.raw" });
    if (readme.ok) lines.push("", "README:", clamp(await readLimitedText(readme)));
  }

  /* A file the builder pointed at, read as raw text through the contents API.
     Same public repository check and size ceiling as every other source —
     only the endpoint is different. */
  if (target.kind === "file" && target.ref && target.path) {
    if (sensitivePath(target.path)) {
      return { ...base, fetched: false, public: true, content: "", error: "Credential file excluded." };
    }
    const res = await get(
      `${api}/contents/${encodePath(target.path)}?ref=${encodeURIComponent(target.ref)}`,
      { ...headers, Accept: "application/vnd.github.raw" },
    );
    if (!res.ok) {
      return {
        ...base,
        fetched: false,
        public: true,
        content: lines.join("\n"),
        error: `File not readable (HTTP ${res.status}).`,
      };
    }
    const text = await readLimitedText(res);
    if (looksBinary(text)) {
      lines.push("", `File: ${target.path} @ ${target.ref}`, "(binary file, not read)");
    } else {
      lines.push("", `File: ${target.path} @ ${target.ref}`, "", clamp(text));
    }
  }

  /* A directory listing. Names and sizes only — the point of a `tree` link is
     usually "these files exist", and fetching every one of them would blow the
     prompt budget on a single piece of evidence. */
  if (target.kind === "dir" && target.ref && target.path) {
    const res = await get(
      `${api}/contents/${encodePath(target.path)}?ref=${encodeURIComponent(target.ref)}`,
      headers,
    );
    if (!res.ok) {
      return {
        ...base,
        fetched: false,
        public: true,
        content: lines.join("\n"),
        error: `Directory not readable (HTTP ${res.status}).`,
      };
    }
    const entries = await readJson<Array<{ name?: string; type?: string; size?: number }>>(res);
    if (Array.isArray(entries)) {
      lines.push("", `Directory: ${target.path} @ ${target.ref} — ${entries.length} entries`);
      for (const entry of entries.slice(0, MAX_DIR_ENTRIES)) {
        const suffix = entry.type === "dir" ? "/" : ` (${entry.size ?? 0} bytes)`;
        lines.push(`  ${entry.name}${suffix}`);
      }
      if (entries.length > MAX_DIR_ENTRIES) {
        lines.push(`  …and ${entries.length - MAX_DIR_ENTRIES} more`);
      }
    }
  }

  if (target.kind === "commit" && target.ref) {
    const res = await get(`${api}/commits/${encodeURIComponent(target.ref)}`, headers);
    if (!res.ok) {
      return { ...base, fetched: false, public: true, content: lines.join("\n"), error: `Commit not readable (HTTP ${res.status}).` };
    }
    const c = await readJson<GitHubCommit>(res);
    lines.push(
      "",
      `Commit ${c.sha?.slice(0, 10)} by ${c.commit?.author?.name} on ${c.commit?.author?.date}`,
      `Message: ${c.commit?.message}`,
      `Changes: +${c.stats?.additions} / -${c.stats?.deletions} across ${c.files?.length ?? 0} files`,
      // File names and counts only. Patch bodies are deliberately not read:
      // the module reviews whether evidence exists, not the source itself.
      `Files: ${(c.files ?? []).slice(0, 40).map((f) => `${f.filename} (${f.status})`).join(", ")}`,
    );
  }

  if (target.kind === "pull" && target.ref) {
    const res = await get(`${api}/pulls/${encodeURIComponent(target.ref)}`, headers);
    if (!res.ok) {
      return { ...base, fetched: false, public: true, content: lines.join("\n"), error: `Pull request not readable (HTTP ${res.status}).` };
    }
    const p = await readJson<GitHubPull>(res);
    lines.push(
      "",
      `Pull request #${p.number}: ${p.title}`,
      `State: ${p.state}${p.merged_at ? ` (merged ${p.merged_at})` : ""}`,
      `Changes: +${p.additions} / -${p.deletions} across ${p.changed_files} files`,
      `Description: ${clamp(p.body ?? "(empty)")}`,
    );
  }

  return { ...base, fetched: true, public: true, content: clamp(lines.join("\n")), ref: target.ref ?? repoBody?.default_branch };
}

/** Strip markup so the model reads prose, not a DOM. */
function htmlToText(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n");
}

async function fetchPage(link: EvidenceLink): Promise<FetchedEvidence> {
  const base = { url: link.url, type: link.type };
  try {
    const { status, contentType, body } = await publicPage(link.url, USER_AGENT, FETCH_TIMEOUT_MS, MAX_BYTES_PER_RESPONSE);
    if (status < 200 || status >= 300 || looksBinary(body)) {
      return { ...base, fetched: false, public: status !== 401 && status !== 403, content: "", error: `Unreadable page (HTTP ${status}).` };
    }
    const content = clamp(/html/i.test(contentType) ? htmlToText(body) : body);
    return { ...base, fetched: Boolean(content), public: true, content };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return {
      ...base,
      fetched: false,
      public: true,
      content: "",
      error: message.includes("abort") ? "The request timed out." : "Could not read a public HTTPS page.",
    };
  }
}

/**
 * Retrieve one evidence link.
 *
 * A source that cannot be read becomes a report entry saying so,
 * because "the module could not see this" is a finding a reviewer needs, not an
 * error that should take the whole report down. Strict callers retry provider throttling.
 */
export async function fetchEvidence(link: EvidenceLink, strict = false): Promise<FetchedEvidence> {
  const target = parseGitHubUrl(link.url);
  try {
    return target ? await fetchGitHub(link, target) : await fetchPage(link);
  } catch (err) {
    if (strict && err instanceof GitHubUnavailableError) throw err;
    return {
      url: link.url,
      type: link.type,
      fetched: false,
      public: true,
      content: "",
      error: "Could not read this public resource.",
    };
  }
}

/** Retrieve every link concurrently. Order matches the input. */
export function fetchAllEvidence(links: readonly EvidenceLink[], strict = false): Promise<FetchedEvidence[]> {
  return Promise.all(links.map((link) => fetchEvidence(link, strict)));
}

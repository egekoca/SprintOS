import { sensitivePath } from "./redact.ts";
import { fetchGitHubFile, fetchGitHubFiles, fetchGitHubTree, parseGitHubUrl, type GitHubTreeEntry } from "./fetch.ts";

/**
 * Deep review's one job: read more of a repository than its README, without
 * ever running any of it.
 *
 * Everything here is a `GET` of a GitHub API endpoint, followed by treating
 * whatever comes back as inert text handed to a language model. There is no
 * `git clone`, no package install, no build step, and no code execution of
 * any kind — cloning a real repository onto a machine that then has to judge
 * hundreds of hackathon submissions is exactly the attack surface this stays
 * out of. A malicious submission can at worst make its own file content say
 * something unpleasant to the model; `prompt.ts`'s existing untrusted-content
 * framing already covers that the same way it covers a hostile README.
 *
 * The file tree is read once, filtered to drop noise (dependency
 * directories, lockfiles, binaries), then read in a fixed priority order —
 * entry points and contracts first, then tests, then everything else — until
 * a character budget runs out. What did not fit is listed by name, so the
 * report can say plainly what the model did not see, the same way a budget
 * cut partway through a long evidence list already does.
 */

const MAX_TREE_ENTRIES = 4_000;
const MAX_FILES_READ = 40;
export const MAX_TOTAL_CHARS = 80_000;
/** Long enough for a whole contract. A file cut before its main function reads as one that has none. */
const MAX_CHARS_PER_FILE = 12_000;

/**
 * The fixed risk checks cost no model tokens, so they read further than the
 * model does. Only with a token, where forty files are one request.
 */
const MAX_FILES_SCANNED = 200;
const MAX_SCAN_BYTES = 2_000_000;
const MAX_SCAN_FILE_BYTES = 150_000;
const BATCH_FILES = 40;
const BATCH_BYTES = 400_000;

const NOISE_DIR = /(^|\/)(node_modules|\.git|dist|build|target|out|vendor|\.next|\.turbo|coverage)(\/|$)/i;
const NOISE_FILE = /\.(lock|lockb|svg|png|jpe?g|gif|ico|webp|woff2?|ttf|eot|wasm|zip|tar|gz|pdf|map)$/i;
const LOCKFILE = /^(package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|poetry\.lock|Gemfile\.lock)$/i;

/** Entry points and on-chain program code — read before anything else. */
const TIER_1 = /(^|\/)(contracts?|programs?|src\/lib\.rs|lib\.rs|Anchor\.toml|Cargo\.toml|main\.(rs|go|py)|index\.(ts|js|tsx|jsx)|package\.json|README)(\/|$|\.)/i;
/** Whatever demonstrates the thing was actually tested. */
const TIER_2 = /(^|\/)(tests?|__tests__|spec)(\/|$)/i;

export interface SourceFile {
  path: string;
  content: string;
}

export interface RepositorySource {
  owner: string;
  repo: string;
  ref: string;
  files: SourceFile[];
  /** Paths that exist in the tree but were not read, in order of omission. */
  omitted: string[];
  /** GitHub's own tree API truncated the listing — the repository has more files than were ever considered. */
  treeTruncated: boolean;
  partial?: boolean;
  /** Every file retrieved, for the fixed risk checks. The model sees only `files`. */
  scanned?: SourceFile[];
  /** Every path in the listing, including the ones never opened. */
  tree?: string[];
}

export function isNoise(path: string): boolean {
  return NOISE_DIR.test(path) || NOISE_FILE.test(path) || LOCKFILE.test(path.split("/").pop() ?? "");
}

export function tierOf(path: string): 0 | 1 | 2 {
  if (TIER_1.test(path)) return 0;
  if (TIER_2.test(path)) return 1;
  return 2;
}

/** Shallower paths read first within a tier — a root-level file is more likely load-bearing than a deeply nested one. */
function depthOf(path: string): number {
  return path.split("/").length;
}

/**
 * Blob entries, noise dropped, in the order they will be read: entry points
 * and contracts first, then tests, then everything else — shallower paths
 * before deeper ones within a tier, alphabetical as the final tiebreak so the
 * order is deterministic rather than whatever GitHub's tree API happened to
 * return. Exported on its own so the prioritisation can be checked without
 * a network call.
 */
export function rankEntries(entries: readonly GitHubTreeEntry[]): GitHubTreeEntry[] {
  return entries
    .filter((entry) => entry.type === "blob" && !isNoise(entry.path))
    .slice(0, MAX_TREE_ENTRIES)
    .sort((a, b) => {
      const tier = tierOf(a.path) - tierOf(b.path);
      if (tier !== 0) return tier;
      const depth = depthOf(a.path) - depthOf(b.path);
      if (depth !== 0) return depth;
      return a.path < b.path ? -1 : a.path > b.path ? 1 : 0;
    });
}

/** Files that act on their own when a project is opened or installed. Checked first, wherever they are. */
const SELF_STARTING = /(?:^|\/)(?:package\.json|setup\.py|build\.rs|binding\.gyp|\.envrc|\.vscode\/tasks\.json|\.devcontainer\/devcontainer\.json|(?:pre|post)?install\.[cm]?js)$/i;

/** Retrieve files for the risk checks in batches. Null when batches are unavailable. */
async function fetchForScan(
  owner: string, repo: string, ref: string, candidates: readonly GitHubTreeEntry[], deadline: number,
): Promise<Map<string, string> | null> {
  const wanted = [...new Set([...candidates.filter((entry) => SELF_STARTING.test(entry.path)), ...candidates])]
    .filter((entry) => readable(entry.path) && (entry.size ?? 0) <= MAX_SCAN_FILE_BYTES);
  const batches: string[][] = [];
  let count = 0;
  let total = 0;
  let bytes = 0;
  for (const entry of wanted) {
    const size = entry.size ?? MAX_CHARS_PER_FILE;
    if (count >= MAX_FILES_SCANNED || total + size > MAX_SCAN_BYTES) break;
    const current = batches.at(-1);
    if (!current || current.length >= BATCH_FILES || bytes + size > BATCH_BYTES) {
      batches.push([entry.path]);
      bytes = size;
    } else {
      current.push(entry.path);
      bytes += size;
    }
    count++;
    total += size;
  }
  if (batches.length === 0) return new Map();
  const results = await Promise.all(batches.map((paths) => fetchGitHubFiles(owner, repo, ref, paths, deadline)));
  // The first batch holds what the model reads. Without it, fall back to one request per file.
  if (!results[0]) return null;
  return new Map(results.flatMap((result) => [...(result ?? [])]));
}

/** Credential files are never opened, and a path that could forge a heading is not worth reading. */
function readable(path: string): boolean {
  return !sensitivePath(path) && path.length <= 300 && !/[\p{Cc}\p{Cf}]/u.test(path);
}

/** Settings, generated output and stock parts. They say little about what a team built, so they come last. */
const BACKGROUND = /(?:^|\/)(?:test_snapshots|__snapshots__|fixtures?|mocks?|generated|components\/ui|public|static|assets|migrations)\/|(?:^|\/)(?:next-env|vite-env|reportWebVitals|setupTests|setupProxy)\b|\.(?:config|setup|d|min|stories|gen)\.[cm]?[jt]sx?$|(?:^|\/)\.[^/]+/i;
const SCREEN = /\.(?:tsx|jsx|vue|svelte|html|dart)$|(?:^|\/)(?:pages|screens|views|components)\//i;
const TEST_FILE = /[._-](?:test|spec)s?\.|(?:^|\/)(?:test|tests|test_[^/]*|[^/]*_test)\.[a-z]+$/i;
const ON_CHAIN = /(?:^|\/)(?:contracts?|programs?)\/.*\.(?:rs|sol|move|cairo)$|\.sol$/i;

/** Words worth looking for in code whatever the rubric says: the places where an app does something. */
const ACTION_WORDS = ["submit", "error", "loading", "success", "transaction", "sign", "invoke", "fetch", "transfer"];
const COMMON_WORDS = new Set("about against also app are been code does flow from have into main make makes more must only over product project really shows that their them there they this uses using what when which with work working".split(" "));

export function focusWords(text: string): string[] {
  const own = (text.toLowerCase().match(/\p{L}{4,}/gu) ?? []).filter((word) => !COMMON_WORDS.has(word));
  return [...new Set([...own, ...ACTION_WORDS])].slice(0, 80);
}

/**
 * The order the Review API reads in.
 *
 * A budget spent on settings files is a budget not spent on the screen where a
 * user pays. Contracts and services, screens, and tests take turns, so none of
 * them can crowd out the others. Within each, files that mention what the
 * rubric asks about come first. Before the contents are known, names decide.
 */
export function readingOrder(
  entries: readonly GitHubTreeEntry[], focus: readonly string[], contents?: ReadonlyMap<string, string>,
): GitHubTreeEntry[] {
  const worth = (entry: GitHubTreeEntry) => {
    const text = `${entry.path}\n${contents?.get(entry.path) ?? ""}`.toLowerCase();
    return (ON_CHAIN.test(entry.path) ? 30 : 0) + 2 * focus.filter((word) => text.includes(word)).length +
      Math.log2(Math.min(entry.size ?? 1_000, MAX_CHARS_PER_FILE) + 1) - depthOf(entry.path) / 2;
  };
  const root = (name: string) => entries.find((entry) => entry.path.toLowerCase() === name);
  const first = [root("readme.md"), root("package.json")].filter((entry) => entry !== undefined);
  const groups: Record<"core" | "screen" | "test" | "rest", { entry: GitHubTreeEntry; value: number }[]> = { core: [], screen: [], test: [], rest: [] };
  for (const entry of entries) {
    if (first.includes(entry)) continue;
    const { path } = entry;
    const group = BACKGROUND.test(path) || !(isCodePath(path) || SCREEN.test(path)) ? "rest"
      : tierOf(path) === 1 || TEST_FILE.test(path) ? "test" : SCREEN.test(path) ? "screen" : "core";
    groups[group].push({ entry, value: worth(entry) });
  }
  // Sorting is stable, so equal files keep the order they came in.
  for (const group of Object.values(groups)) group.sort((a, b) => b.value - a.value);
  const order = [...first];
  while (groups.core.length || groups.screen.length || groups.test.length) {
    for (const turn of ["core", "screen", "core", "screen", "test"] as const) {
      const next = groups[turn].shift();
      if (next) order.push(next.entry);
    }
  }
  return [...order, ...groups.rest.map((one) => one.entry)];
}

/** A small first pass should not spend its entire budget on READMEs and manifests. */
export function sampleOrder(ranked: readonly GitHubTreeEntry[]) {
  const code = ranked.filter((entry) => isCodePath(entry.path));
  const tests = (entry: GitHubTreeEntry) => tierOf(entry.path) === 1 || /[._](test|spec)\./i.test(entry.path);
  const implementation = code.filter((entry) => !tests(entry));
  const first = [
    implementation[0],
    code.find(tests),
    ranked.find(({ path }) => /(^|\/)(package\.json|Cargo\.toml|pyproject\.toml|go\.mod)$/i.test(path)),
    implementation[1],
  ].filter((entry) => entry !== undefined);
  return [...new Set([...first, ...code, ...ranked])];
}

export function isCodePath(path: string): boolean {
  return /\.(?:[cm]?[jt]sx?|rs|sol|go|py|rb|java|kt|c|cpp|cs|swift|dart|php|vue|svelte|move|scala|exs?|sh|sql)$/i.test(path);
}

/**
 * Read as much of a repository's real source as the character budget allows,
 * at the given ref (branch or commit), in priority order.
 *
 * Never throws for an ordinary repository problem (empty, truncated listing,
 * an unreadable file) — those become an empty or partial `files` array, the
 * same "could not see" shape the rest of the advisory pipeline already uses.
 * Only a network-level failure on the tree listing itself propagates, since
 * without a file list there is nothing left to try reading.
 */
export async function fetchRepositorySource(
  owner: string,
  repo: string,
  ref = "HEAD",
  budget = MAX_TOTAL_CHARS,
  maxAttempts = MAX_FILES_READ,
  deadline = Date.now() + 45_000,
  sample = false,
  focus?: readonly string[],
): Promise<RepositorySource> {
  const tree = await fetchGitHubTree(owner, repo, ref);
  const ranked = rankEntries(tree.entries);
  let candidates = sample ? sampleOrder(ranked) : focus ? readingOrder(ranked, focus) : ranked;

  const files: SourceFile[] = [];
  const omitted: string[] = [];
  const batch = process.env.SPRINTOS_GITHUB_PUBLIC_TOKEN?.trim()
    ? await fetchForScan(owner, repo, ref, candidates, deadline) : null;
  if (batch && focus && !sample) candidates = readingOrder(ranked, focus, batch);
  let attempted = 0;
  let partial = candidates.length < tree.entries.filter((entry) => entry.type !== "tree").length;

  for (const entry of candidates) {
    if (attempted >= maxAttempts || budget <= 0 || (!batch && Date.now() >= deadline) || !readable(entry.path)) {
      omitted.push(entry.path);
      continue;
    }
    attempted++;
    const limit = Math.min(sample ? 2_000 : MAX_CHARS_PER_FILE, budget);
    const content = batch ? shortened(batch.get(entry.path), limit)
      : await fetchGitHubFile(owner, repo, entry.path, ref, limit);
    if (content === null) {
      omitted.push(entry.path);
      continue;
    }
    if (content.endsWith("…[truncated]")) partial = true;
    files.push({ path: entry.path, content });
    budget -= content.length;
  }

  return {
    owner, repo, ref, files, omitted, treeTruncated: tree.truncated, partial,
    scanned: batch ? [...batch].map(([path, content]) => ({ path, content })) : files.map((file) => ({ ...file })),
    tree: tree.entries.filter((entry) => entry.type === "blob").map((entry) => entry.path),
  };
}

function shortened(content: string | undefined, limit: number): string | null {
  if (content === undefined) return null;
  return content.length > limit ? `${content.slice(0, limit)}\n…[truncated]` : content;
}

/** Render a read repository as one block of text for the prompt. */
export function renderRepositorySource(source: RepositorySource): string {
  const parts = [
    `Repository source read at ${source.owner}/${source.repo}@${source.ref} ` +
      `(${source.files.length} file${source.files.length === 1 ? "" : "s"} read` +
      `${source.omitted.length > 0 ? `, ${source.omitted.length} not read for space` : ""}):`,
  ];
  for (const file of source.files) {
    parts.push("", `--- ${file.path} ---`, file.content);
  }
  if (source.omitted.length > 0) {
    parts.push("", "Not read (first 10 paths):", ...source.omitted.slice(0, 10).map((p) => `  ${p.slice(0, 150)}`));
  }
  if (source.treeTruncated) {
    parts.push("", "(The repository's own file listing was too large for GitHub to return in full; some files were never even considered.)");
  }
  return parts.join("\n");
}

export type { GitHubTreeEntry };
export { parseGitHubUrl };

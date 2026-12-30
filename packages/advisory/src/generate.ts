import { randomUUID } from "node:crypto";
import { z } from "zod";
import { MAX_EVIDENCE } from "@sprintos/schemas/milestone";
import {
  type AdvisoryReport,
  type CriteriaDocument,
  type EvidenceBundle,
  type SecurityReview,
  DISCLAIMER,
  REPORT_SCHEMA_VERSION,
  sha256Prefixed,
} from "@sprintos/schemas";
import { fetchAllEvidence, GitHubUnavailableError, parseGitHubUrl, type FetchedEvidence } from "./fetch.ts";
import { screen } from "./guard.ts";
import { redact } from "./redact.ts";
import { scanForRisk } from "./risk.ts";
import { buildUserPrompt, SECURITY_PROMPT, SYSTEM_PROMPT } from "./prompt.ts";
import { type Draft, type DraftSecurityFinding, normalizeCriterionId, parseReport, validateDraft } from "./validate.ts";
import { requestStructuredJson } from "./openai.ts";
import { fetchRepositorySource, MAX_TOTAL_CHARS, renderRepositorySource, type RepositorySource } from "./source.ts";

export const DEFAULT_MODEL = process.env.OPENAI_MODEL?.trim() || "gpt-5.6";

/**
 * How hard the model thinks, and how much it may write.
 *
 * Measured on this workload, the bill is almost entirely output: the input runs
 * around 3,800 tokens a report, while a ceiling of 16,000 output tokens let
 * reasoning run for as long as it liked and reasoning bills as output.
 *
 * The task does not need much of it. Read five sources, judge four written
 * criteria against them, cite the links used, and emit JSON — structured
 * extraction rather than a problem to solve. `low` is the right default and
 * `medium` remains one environment variable away if a harder milestone ever
 * needs it.
 *
 * The cap is the safety net rather than the lever: a full report is well under
 * 2,000 tokens, so 4,000 leaves room for reasoning without leaving room for a
 * runaway.
 */
const REASONING_EFFORT = (process.env.OPENAI_REASONING_EFFORT?.trim() ||
  "low") as "low" | "medium" | "high";
const MAX_OUTPUT_TOKENS = Number(process.env.OPENAI_MAX_OUTPUT_TOKENS) || 4_000;

/**
 * What the model is asked to return.
 *
 * Narrower than the stored report on purpose: `binding`, `disclaimer`,
 * `report_hash` and the identifiers are set by this module afterwards, so
 * there is no shape in which the model could assert that its own report is
 * binding.
 */
const SECURITY_KINDS = [
  "leaked_secret",
  "destructive_command",
  "install_hook",
  "obfuscated_code",
  "unexpected_network_call",
  "dependency_risk",
  "other",
] as const;

/**
 * Exactly as many assessments as there are criteria — no more, no fewer.
 *
 * Bounding the array to the rubric's own length, rather than to one constant,
 * is what lets a hackathon's twelve-criterion rubric through while still
 * leaving the model no room to invent a thirteenth. `validate.ts` checks the
 * ids themselves; this only checks the count.
 */
function modelOutput(criteriaCount: number, withSecurity: boolean) {
  const base = {
    advisory_score: z.number().int().min(0).max(100),
    recommendation: z.enum(["ReadyForReview", "RevisionSuggested"]),
    criteria: z
      .array(
        z.object({
          id: z.string(),
          text: z.string(),
          verdict: z.enum(["met", "partially_met", "not_met", "cannot_verify"]),
          score: z.number().int().min(0).max(100),
          confidence: z.enum(["high", "medium", "low"]),
          supporting_links: z.array(z.string()),
          rationale: z.string(),
        }),
      )
      .min(1)
      .max(criteriaCount),
    missing_information: z.array(z.string()).max(20),
  };

  return withSecurity
    ? z.object({
        ...base,
        security_findings: z
          .array(
            z.object({
              kind: z.enum(SECURITY_KINDS),
              severity: z.enum(["high", "medium", "low"]),
              path: z.string(),
              detail: z.string(),
            }),
          )
          .max(20),
      })
    : z.object(base);
}

export function modelOutputSchema(criteriaCount: number, withSecurity: boolean) {
  const properties: Record<string, unknown> & { security_findings?: unknown } = {
    advisory_score: { type: "integer", minimum: 0, maximum: 100 },
    recommendation: { type: "string", enum: ["ReadyForReview", "RevisionSuggested"] },
    criteria: {
      type: "array",
      minItems: 1,
      maxItems: criteriaCount,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["id", "text", "verdict", "score", "confidence", "supporting_links", "rationale"],
        properties: {
          id: { type: "string" },
          text: { type: "string" },
          verdict: { type: "string", enum: ["met", "partially_met", "not_met", "cannot_verify"] },
          score: { type: "integer", minimum: 0, maximum: 100 },
          confidence: { type: "string", enum: ["high", "medium", "low"] },
          supporting_links: { type: "array", items: { type: "string" } },
          rationale: { type: "string" },
        },
      },
    },
    missing_information: { type: "array", maxItems: 20, items: { type: "string" } },
  };
  const required = ["advisory_score", "recommendation", "criteria", "missing_information"];

  if (withSecurity) {
    /* `path` is required rather than optional: a finding nobody can point at
       is a guess about somebody's code, and the prompt says to leave those
       out. A finding about the repository as a whole says so in `path`. */
    properties.security_findings = {
      type: "array",
      maxItems: 20,
      items: {
        type: "object",
        additionalProperties: false,
        required: ["kind", "severity", "path", "detail"],
        properties: {
          kind: { type: "string", enum: SECURITY_KINDS },
          severity: { type: "string", enum: ["high", "medium", "low"] },
          path: { type: "string" },
          detail: { type: "string" },
        },
      },
    };
    required.push("security_findings");
  }

  return { type: "object", additionalProperties: false, required, properties } as const;
}

/**
 * Room to write, sized to the rubric.
 *
 * The fixed 4,000 was measured against a four-criterion milestone. A rubric
 * with twenty criteria needs twenty rationales, and a ceiling that fits four
 * truncates the answer into a parse failure rather than a short report — so
 * the floor grows with the rubric while the configured default still wins
 * whenever it is the larger of the two.
 */
export function outputBudget(asked: number, criteriaCount: number, withSecurity: boolean): number {
  const floor = 1_500 + 400 * criteriaCount + (withSecurity ? 1_500 : 0);
  return Math.max(asked, floor);
}

export interface GenerateOptions {
  criteria: CriteriaDocument;
  evidence: EvidenceBundle;
  model?: string;
  /**
   * Overrides for a "Deep Review": the same pipeline, asked to think harder
   * and read more of what it fetched. Defaults to the module's own low-cost
   * constants, so every existing caller is unaffected.
   */
  reasoningEffort?: "low" | "medium" | "high";
  maxOutputTokens?: number;
  /** Injected in tests and fixtures so no network call is made. */
  fetcher?: (bundle: EvidenceBundle) => Promise<FetchedEvidence[]>;
  /**
   * Read each `repo`-typed evidence link's actual source, in addition to its
   * metadata — still never executed, only read as text (see `source.ts`).
   * Replaces that evidence entry's `content` with the deep read; everything
   * else about the pipeline, including the citation-validation rule that a
   * cited link must be one of the submitted ones, is unchanged.
   */
  deepSource?: boolean;
  sampleSource?: boolean;
  /** How much code to read, and the words that decide what is read first. Set by the Review API. */
  reading?: { chars: number; files: number; focus: readonly string[] };
  /** Injected in tests so no network call is made for the deep source read. */
  sourceFetcher?: (owner: string, repo: string) => Promise<RepositorySource>;
}

/**
 * Raised when a report cannot be produced.
 *
 * The reviewer screen catches this and carries on: Approve and Hold stay
 * available with no report at all. The module is an aid, and an aid that is
 * down must not stop a human from working.
 */
export class AdvisoryUnavailableError extends Error {
  override readonly cause?: unknown;

  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = "AdvisoryUnavailableError";
    this.cause = cause;
  }
}

/** Where untrusted text tried to steer the review, and how much of it was removed before the model. */
export interface Screening {
  withheld: number;
  hidden: number;
  places: string[];
}

/** Screen one piece of untrusted text and remember where something was found. */
export function screened(text: string, place: string, record: Screening): string {
  const result = screen(text);
  if (result.withheld || result.hidden) {
    record.withheld += result.withheld;
    record.hidden += result.hidden;
    if (!record.places.includes(place)) record.places.push(place);
  }
  return result.text;
}

/** One shared source budget per submission, including failed file requests. */
export async function prepareEvidence(options: GenerateOptions, strict = false) {
  const deadline = Date.now() + 45_000;
  const fetched = options.fetcher
    ? await options.fetcher(options.evidence)
    : await fetchAllEvidence(options.evidence.links, strict);
  const paths = new Set<string>();
  const sources = new Map<FetchedEvidence, RepositorySource>();
  const screening: Screening = { withheld: 0, hidden: 0, places: [] };
  const risks: DraftSecurityFinding[] = [];
  const scan = { files: 0, listed: 0 };
  let readFully = true;
  const sample = options.sampleSource === true;
  if (options.deepSource || sample) {
    const repos = fetched.filter((entry) => entry.type === "repo");
    for (const entry of repos) {
      const target = parseGitHubUrl(entry.url);
      if (!entry.fetched || !entry.public || target?.kind !== "repo" || Date.now() >= deadline) {
        readFully = false;
        continue;
      }
      try {
        const source = options.sourceFetcher
          ? await options.sourceFetcher(target.owner, target.repo)
          : await fetchRepositorySource(target.owner, target.repo, entry.ref,
              Math.floor((sample ? 8_000 : options.reading?.chars ?? MAX_TOTAL_CHARS) / repos.length),
              Math.floor((sample ? 4 : options.reading?.files ?? 40) / repos.length), deadline, sample, options.reading?.focus);
        if (!source.files.length || source.partial || source.treeTruncated || source.omitted.length) readFully = false;
        // Before redaction, so a committed key is still recognised. No value is copied into a finding.
        const scanned = source.scanned ?? source.files;
        risks.push(...scanForRisk(scanned, source.tree));
        scan.files += scanned.length;
        scan.listed += source.tree?.length ?? scanned.length;
        if (source.files.length) {
          sources.set(entry, source);
          source.files.forEach((file, i) => {
            // A file name is the entrant's text too.
            if (screened(file.path, `file name ${i + 1}`, screening) !== file.path) file.path = `renamed-file-${i + 1}`;
            paths.add(file.path);
            file.content = screened(redact(file.content), file.path.slice(0, 120), screening);
          });
          // The Review API sends each file in a field of its own. Headings inside one text can be forged.
          if (!strict) entry.content += `\n\n${renderRepositorySource(source)}`;
        }
      } catch (err) {
        if (strict && err instanceof GitHubUnavailableError) throw err;
        readFully = false;
      }
    }
  }
  // Covers the README, page text, descriptions and file names. Source files were already screened above.
  for (const item of fetched) item.content = screened(redact(item.content), item.url, screening);
  return { fetched, paths, readFully, sources, screening, risks, scan };
}

/**
 * Produce an advisory report for one milestone.
 *
 * Runs only when called. Nothing in this package schedules, polls, or watches a
 * repository, and there is no webhook that reaches it.
 */
export async function generateReport(options: GenerateOptions): Promise<AdvisoryReport> {
  const { criteria, evidence } = options;
  const model = options.model ?? DEFAULT_MODEL;

  // Criteria are created before the contract assigns its numeric engagement
  // id and are bound later by their on-chain content hash. The milestone index
  // must still agree; the final report identity comes from the post-creation
  // evidence bundle.
  if (criteria.milestone_idx !== evidence.milestone_idx) {
    throw new AdvisoryUnavailableError(
      "The criteria and the evidence bundle describe different milestone indexes.",
    );
  }

  const { fetched, paths, readFully, risks } = await prepareEvidence(options);
  const sourceRead = paths.size > 0;

  const criteriaCount = criteria.criteria.length;

  let draft: Draft;
  try {
    const response = await requestStructuredJson({
      model,
      maxOutputTokens: outputBudget(
        options.maxOutputTokens ?? MAX_OUTPUT_TOKENS,
        criteriaCount,
        sourceRead,
      ),
      reasoningEffort: options.reasoningEffort ?? REASONING_EFFORT,
      instructions: sourceRead ? `${SYSTEM_PROMPT}\n\n${SECURITY_PROMPT}` : SYSTEM_PROMPT,
      input: buildUserPrompt(criteria, fetched),
      name: "advisory_report",
      schema: modelOutputSchema(criteriaCount, sourceRead),
    });
    draft = modelOutput(criteriaCount, sourceRead).parse(response) as Draft;
  } catch (err) {
    if (err instanceof AdvisoryUnavailableError) throw err;
    throw new AdvisoryUnavailableError(
      err instanceof Error ? err.message : "The advisory service could not be reached.",
      err,
    );
  }

  renumbered(draft, criteria);

  validateDraft(draft, criteria, evidence.links);

  /* Store the sponsor's own id for each criterion, not whatever spelling the
     model handed back. The report is read next to the criteria document, and
     a reviewer should not have to work out that `[c1]` and `c1` are the same
     requirement. */
  draft.criteria = draft.criteria.map((assessed) => {
    const match = criteria.criteria.find(
      (c) => normalizeCriterionId(c.id) === normalizeCriterionId(assessed.id),
    );
    return match ? { ...assessed, id: match.id, text: match.text } : assessed;
  });

  return assembleReport({
    draft,
    criteria,
    evidence,
    fetched,
    model,
    ...(sourceRead ? { security: securityOf(draft, readFully, paths, risks) } : {}),
  });
}

/** The report schema's own cap on findings. */
const MAX_FINDINGS = 20;

interface AssembleInput {
  draft: Draft;
  criteria: CriteriaDocument;
  evidence: EvidenceBundle;
  fetched: readonly FetchedEvidence[];
  model: string;
  /** Only ever set when source was actually read — see `SecurityReview`. */
  security?: SecurityReview;
  /** Overrides for deterministic fixtures. */
  reportId?: string;
  generatedAt?: string;
}

/**
 * The model's notes, kept only where they point at a file.
 *
 * A finding with no path is a guess about somebody's code, which the prompt
 * tells the model to leave out; dropping it here rather than refusing the
 * whole report keeps one stray note from throwing away a sound assessment of
 * the rubric, which is the part a judge is waiting on.
 */
export function securityOf(
  draft: Draft, readFully: boolean, paths?: ReadonlySet<string>, risks: readonly DraftSecurityFinding[] = [],
): SecurityReview {
  const findings = (draft.security_findings ?? [])
    .filter((finding) => finding.path.trim().length > 0 && (!paths || paths.has(finding.path.trim())))
    .map((finding) => ({
      kind: finding.kind,
      severity: finding.severity,
      path: finding.path.trim().slice(0, 300),
      detail: redact(finding.detail.trim()).slice(0, 600),
    }))
    .filter((finding) => finding.detail.length > 0);

  // The fixed checks come first and are never dropped for the model's. It has no say in what they found.
  const fixed = risks.map((finding) => ({
    ...finding, path: finding.path.slice(0, 300), detail: `Automatic check. ${finding.detail}`,
  }));
  return { source_reviewed: true, read_fully: readFully, findings: [...fixed, ...findings].slice(0, MAX_FINDINGS) };
}

/**
 * Attach the module's own fields and seal the report with a hash.
 *
 * `binding: false` and the disclaimer are written here, from constants, not
 * copied from anything the model produced.
 */
/**
 * The model answering with the list number instead of the criterion id.
 *
 * The prompt numbers the criteria — "1. [technical] Technical execution" —
 * and asks for the id in brackets. Occasionally the answer comes back keyed
 * `1`, `2`, `3`. Everything about the assessment is sound; only the label is
 * wrong, and refusing it costs a caller a paid review and a 422 over a
 * naming slip.
 *
 * Recovered only when it is unambiguous: not one returned id matches a real
 * criterion, there are exactly as many as were asked for, and they are
 * exactly the numbers 1..n. The number is then read as the position in the
 * list the prompt printed, which is the only thing it could have been. Any
 * doubt and nothing is touched — `validateDraft` refuses it a moment later,
 * which is the right outcome for an answer nobody can place.
 */
export function renumbered(draft: Draft, criteria: CriteriaDocument): void {
  const given = draft.criteria.map((one) => normalizeCriterionId(one.id));
  const asked = criteria.criteria.map((one) => normalizeCriterionId(one.id));

  if (given.length !== asked.length) return;
  if (given.some((id) => asked.includes(id))) return;

  const numbers = given.map((id) => Number(id));

  if (numbers.some((n) => !Number.isInteger(n))) return;
  if ([...numbers].sort((a, b) => a - b).join() !== asked.map((_, i) => i + 1).join()) return;

  draft.criteria = draft.criteria.map((assessed) => {
    const match = criteria.criteria[Number(normalizeCriterionId(assessed.id)) - 1];

    return match ? { ...assessed, id: match.id, text: match.text } : assessed;
  });
}

/**
 * The report schema's own caps, applied where the report is written.
 *
 * A deep review reads far more than a README, and the model writes to match:
 * longer rationales, longer notes about what is missing. Reaching a cap here
 * used to throw out of `parseReport`, past the catch around the model call,
 * and the public Review API could only answer that as a 500 — discarding a
 * call that had already been paid for and whose judgement was sound, over a
 * sentence being too long.
 *
 * A trimmed rationale is still the model's reasoning, and it says it was
 * trimmed. Refusing the whole report tells a reader nothing at all.
 */
const MAX_RATIONALE = 600;
const MAX_MISSING_NOTE = 300;
const MAX_MISSING_NOTES = 20;

/** Cut to fit, on a word boundary when one is near, and say so. */
function fitted(text: string, limit: number): string {
  if (text.length <= limit) return text;

  const cut = text.slice(0, limit - 1);
  const space = cut.lastIndexOf(" ");

  return `${(space > limit - 80 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export function assembleReport(input: AssembleInput): AdvisoryReport {
  const { draft, criteria, evidence, fetched, model, security } = input;

  const withoutHash = {
    schema_version: REPORT_SCHEMA_VERSION,
    report_id: input.reportId ?? randomUUID(),
    engagement_id: evidence.engagement_id,
    milestone_idx: criteria.milestone_idx,
    generated_at: input.generatedAt ?? new Date().toISOString(),
    model,
    binding: false as const,
    disclaimer: DISCLAIMER,
    advisory_score: draft.advisory_score,
    recommendation: draft.recommendation as AdvisoryReport["recommendation"],
    criteria: draft.criteria.map((assessed) => ({
      ...assessed,
      rationale: fitted(assessed.rationale, MAX_RATIONALE),
      /* The same link cited twice is one citation. Repeats were reaching the
         five-link cap without adding a single source. */
      supporting_links: [...new Set(assessed.supporting_links)].slice(0, MAX_EVIDENCE),
    })) as AdvisoryReport["criteria"],
    evidence: fetched.map((f) => ({
      url: f.url,
      type: f.type,
      fetched: f.fetched,
      public: f.public,
      summary: f.fetched ? summarize(f.content) : (f.error ?? "Not retrieved."),
      ...(f.error ? { error: f.error } : {}),
    })),
    missing_information: draft.missing_information
      .slice(0, MAX_MISSING_NOTES)
      .map((note) => fitted(note, MAX_MISSING_NOTE)),
    /* Omitted, never emptied, when no source was read: the absence of the
       field and an empty findings list say different things, and only one of
       them is "code was read and nothing was noticed". */
    ...(security ? { security } : {}),
  };

  return parseReport({ ...withoutHash, report_hash: sha256Prefixed(withoutHash) });
}

/** First couple of lines of a fetched source, for the evidence table. */
function summarize(content: string): string {
  const summary = content.split("\n").filter(Boolean).slice(0, 3).join(" · ");
  return summary.length > 800 ? `${summary.slice(0, 797)}...` : summary;
}

/**
 * Recompute a report's hash and compare.
 *
 * Lets a reviewer — or an Ambassador auditing the evidence pack — confirm that
 * a stored report is byte-identical to the one that was generated.
 */
export function verifyReportHash(report: AdvisoryReport): boolean {
  const { report_hash, ...rest } = report;
  return sha256Prefixed(rest) === report_hash;
}

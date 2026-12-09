import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  type AdvisoryReport,
  type CriteriaDocument,
  type EvidenceBundle,
  type SecurityReview,
  DISCLAIMER,
  REPORT_SCHEMA_VERSION,
  sha256Prefixed,
} from "@sprintos/schemas";
import { fetchAllEvidence, parseGitHubUrl, type FetchedEvidence } from "./fetch.ts";
import { buildUserPrompt, SECURITY_PROMPT, SYSTEM_PROMPT } from "./prompt.ts";
import { type Draft, normalizeCriterionId, parseReport, validateDraft } from "./validate.ts";
import { requestStructuredJson } from "./openai.ts";
import { fetchRepositorySource, renderRepositorySource } from "./source.ts";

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
  /** Injected in tests so no network call is made for the deep source read. */
  sourceFetcher?: (owner: string, repo: string) => Promise<string>;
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

  const fetched = options.fetcher
    ? await options.fetcher(evidence)
    : await fetchAllEvidence(evidence.links);

  /* Whether a line of the submission's own code was actually opened. The
     security notes hang off this rather than off `deepSource`: a deep review
     of a submission with no readable repository read no code, and a report
     saying "nothing found" there would be a clean bill of health nobody
     earned. */
  let sourceRead = false;
  let sourceReadFully = true;

  if (options.deepSource) {
    for (const entry of fetched) {
      if (entry.type !== "repo" || !entry.fetched) continue;
      const target = parseGitHubUrl(entry.url);
      if (target?.kind !== "repo") continue;
      try {
        let rendered: string;
        if (options.sourceFetcher) {
          rendered = await options.sourceFetcher(target.owner, target.repo);
        } else {
          const source = await fetchRepositorySource(target.owner, target.repo);
          rendered = renderRepositorySource(source);
          if (source.omitted.length > 0 || source.treeTruncated) sourceReadFully = false;
        }
        entry.content = `${entry.content}\n\n${rendered}`;
        sourceRead = true;
      } catch {
        // A deep read failing is a narrower evidence, not a failed report —
        // the model still has the metadata summary fetched above.
      }
    }
  }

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

  validateDraft(draft, criteria, evidence.links);

  /* Store the sponsor's own id for each criterion, not whatever spelling the
     model handed back. The report is read next to the criteria document, and
     a reviewer should not have to work out that `[c1]` and `c1` are the same
     requirement. */
  draft.criteria = draft.criteria.map((assessed) => {
    const match = criteria.criteria.find(
      (c) => normalizeCriterionId(c.id) === normalizeCriterionId(assessed.id),
    );
    return match ? { ...assessed, id: match.id } : assessed;
  });

  return assembleReport({
    draft,
    criteria,
    evidence,
    fetched,
    model,
    ...(sourceRead ? { security: securityOf(draft, sourceReadFully) } : {}),
  });
}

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
export function securityOf(draft: Draft, readFully: boolean): SecurityReview {
  const findings = (draft.security_findings ?? [])
    .filter((finding) => finding.path.trim().length > 0)
    .map((finding) => ({
      kind: finding.kind,
      severity: finding.severity,
      path: finding.path.trim().slice(0, 300),
      detail: finding.detail.trim().slice(0, 600),
    }))
    .filter((finding) => finding.detail.length > 0);

  return { source_reviewed: true, read_fully: readFully, findings };
}

/**
 * Attach the module's own fields and seal the report with a hash.
 *
 * `binding: false` and the disclaimer are written here, from constants, not
 * copied from anything the model produced.
 */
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
    criteria: draft.criteria as AdvisoryReport["criteria"],
    evidence: fetched.map((f) => ({
      url: f.url,
      type: f.type,
      fetched: f.fetched,
      public: f.public,
      summary: f.fetched ? summarize(f.content) : (f.error ?? "Not retrieved."),
      ...(f.error ? { error: f.error } : {}),
    })),
    missing_information: draft.missing_information,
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

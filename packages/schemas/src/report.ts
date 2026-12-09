import { z } from "zod";
import { EvidenceType, MAX_EVIDENCE, MAX_REVIEW_CRITERIA } from "./milestone.ts";

/**
 * The advisory report.
 *
 * Two fields carry the project's central guarantee and are pinned as literals
 * so a report can never be constructed claiming otherwise: `binding` is always
 * false, and `disclaimer` always says so in words. A report is an opinion
 * handed to a human, and nothing else in the system reads it.
 */

export const REPORT_SCHEMA_VERSION = "1.0.0" as const;

export const DISCLAIMER =
  "Advisory only. This report is not binding. It cannot approve a milestone, authorize a transaction, or release funds. Only the assigned human reviewer can do that, by signing with their own wallet." as const;

export const CriterionVerdict = z.enum([
  /** The evidence plainly satisfies the criterion. */
  "met",
  /** Some of it is there; something specific is missing. */
  "partially_met",
  /** The evidence contradicts the criterion or shows it undone. */
  "not_met",
  /**
   * The evidence does not say. Distinct from `not_met` on purpose: a dead link
   * or a private repo is the module failing to see, not the builder failing to
   * deliver, and collapsing the two would quietly punish builders for the
   * module's blind spots.
   */
  "cannot_verify",
]);
export type CriterionVerdict = z.infer<typeof CriterionVerdict>;

export const Confidence = z.enum(["high", "medium", "low"]);

export const Recommendation = z.enum(["ReadyForReview", "RevisionSuggested"]);
export type Recommendation = z.infer<typeof Recommendation>;

export const CriterionAssessment = z.object({
  id: z.string(),
  text: z.string(),
  verdict: CriterionVerdict,
  /**
   * Zero to a hundred, on the same scale as `advisory_score` — one number per
   * criterion rather than only a four-value verdict. Optional so the three
   * Month-1 sample reports, generated before this field existed, keep their
   * published hashes unchanged; every report generated from here on carries
   * it. Exists for a caller who weights criteria themselves (the public
   * Review API's callers judge against their own rubric's own weights) and
   * needs a number to weight, not a category to re-interpret into one.
   */
  score: z.number().int().min(0).max(100).optional(),
  confidence: Confidence,
  /** Must be a subset of the submitted evidence URLs — enforced on validation. */
  supporting_links: z.array(z.url()).max(MAX_EVIDENCE),
  rationale: z.string().min(1).max(600),
});
export type CriterionAssessment = z.infer<typeof CriterionAssessment>;

export const EvidenceAssessment = z.object({
  url: z.url(),
  type: EvidenceType,
  /** Whether the module successfully retrieved it. */
  fetched: z.boolean(),
  /** Whether it was publicly readable. Private sources are never opened. */
  public: z.boolean(),
  summary: z.string().max(800),
  error: z.string().max(300).optional(),
});
export type EvidenceAssessment = z.infer<typeof EvidenceAssessment>;

/**
 * What a security note is about.
 *
 * Deliberately a short, closed list of things that are checkable by reading
 * code rather than by running it — the only thing this system ever does with a
 * submission's source (see `packages/advisory/src/source.ts`). It is not a
 * vulnerability scanner's taxonomy and must not be read as one.
 */
export const SecurityFindingKind = z.enum([
  /** A credential, token or private key committed into the repository. */
  "leaked_secret",
  /** Code that deletes, overwrites or exfiltrates outside its own workspace. */
  "destructive_command",
  /** An install or build hook that runs on `npm install` rather than on use. */
  "install_hook",
  /** Minified, encoded or otherwise deliberately unreadable code in a source tree. */
  "obfuscated_code",
  /** A request to a host that has nothing to do with what the project claims to do. */
  "unexpected_network_call",
  /** A dependency that is typosquatted, unpinned to a fork, or pulled from outside a registry. */
  "dependency_risk",
  /** Something worth a human's attention that none of the above describes. */
  "other",
]);
export type SecurityFindingKind = z.infer<typeof SecurityFindingKind>;

export const SecurityFinding = z.object({
  kind: SecurityFindingKind,
  severity: z.enum(["high", "medium", "low"]),
  /** The file it was read in, as the source tree spelled it. Absent when it is about the repository as a whole. */
  path: z.string().max(300).optional(),
  detail: z.string().min(1).max(600),
});
export type SecurityFinding = z.infer<typeof SecurityFinding>;

/**
 * Notes from reading a submission's source, for a human who has to decide
 * whether to run it.
 *
 * Three things this is not, all three load-bearing:
 *
 * 1. **Not a scan.** Nothing was executed, installed, built or sandboxed —
 *    the source was read as text, exactly as the criteria assessment reads
 *    it. A reader who needs an actual audit still needs an actual audit.
 * 2. **Not a verdict.** Findings never move `advisory_score` and never change
 *    a criterion's verdict. A hackathon's rubric is the judges', and a
 *    security note is not a scoring criterion they chose; it sits beside the
 *    score so nobody has to re-weight their rubric to see it.
 * 3. **Not a clean bill of health.** `findings: []` means nothing was noticed
 *    in what was read, which is a far weaker claim than safety. `read_fully`
 *    says whether the whole tree even fit in the budget.
 */
export const SecurityReview = z.object({
  /** Always true: the field is absent entirely when no source was read. */
  source_reviewed: z.literal(true),
  /** False when a size budget cut the read short — findings cover only what was read. */
  read_fully: z.boolean(),
  findings: z.array(SecurityFinding).max(20),
});
export type SecurityReview = z.infer<typeof SecurityReview>;

export const AdvisoryReport = z.object({
  schema_version: z.literal(REPORT_SCHEMA_VERSION),
  report_id: z.uuid(),
  engagement_id: z.string(),
  milestone_idx: z.number().int().min(0),
  generated_at: z.iso.datetime(),
  model: z.string(),

  /** Always false. The type system will not let a binding report exist. */
  binding: z.literal(false),
  disclaimer: z.literal(DISCLAIMER),

  advisory_score: z.number().int().min(0).max(100),
  recommendation: Recommendation,

  criteria: z.array(CriterionAssessment).min(1).max(MAX_REVIEW_CRITERIA),
  evidence: z.array(EvidenceAssessment).max(MAX_EVIDENCE),
  missing_information: z.array(z.string().max(300)).max(20),

  /**
   * Present only on a report whose source was actually read — a deep review.
   * Optional, and omitted rather than emptied, so a report that never opened
   * a line of code cannot be mistaken for one that opened it and found
   * nothing. Reports generated before this field existed keep their published
   * hashes unchanged.
   */
  security: SecurityReview.optional(),

  /** sha256 of the canonical report with this field removed. */
  report_hash: z.string().regex(/^sha256:[0-9a-f]{64}$/),
});
export type AdvisoryReport = z.infer<typeof AdvisoryReport>;

/** The report before hashing — what the model is asked to produce. */
export const AdvisoryReportDraft = AdvisoryReport.omit({
  report_hash: true,
  report_id: true,
  generated_at: true,
  model: true,
  binding: true,
  disclaimer: true,
  schema_version: true,
  engagement_id: true,
  milestone_idx: true,
});
export type AdvisoryReportDraft = z.infer<typeof AdvisoryReportDraft>;

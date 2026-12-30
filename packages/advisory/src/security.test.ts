/**
 * Reading a submission's source for risk, and the three things that reading
 * is careful not to claim.
 *
 * A hackathon judge is about to clone a stranger's repository onto their own
 * machine. The notes this produces are for that moment. What makes them
 * trustworthy is less what they say than what they refuse to say: they never
 * appear on a report that read no code, they never move a score, and an empty
 * list is never dressed up as a clean bill of health.
 */
import { test } from "node:test";
import assert from "node:assert/strict";
import { AdvisoryReport, type CriteriaDocument, type EvidenceBundle } from "@sprintos/schemas";
import { assembleReport, generateReport, modelOutputSchema, outputBudget, securityOf } from "./generate.ts";
import { SECURITY_PROMPT } from "./prompt.ts";
import type { FetchedEvidence } from "./fetch.ts";
import type { Draft } from "./validate.ts";

const REPO = "https://github.com/egekoca/SprintOS";

function criteriaOf(count: number): CriteriaDocument {
  return {
    schema_version: "1.0.0",
    engagement_id: "0",
    milestone_idx: 0,
    title: "Hackathon rubric",
    criteria: Array.from({ length: count }, (_, i) => ({
      id: `c${i + 1}`,
      text: `Criterion number ${i + 1} the judges fixed before submissions opened`,
    })),
  };
}

const evidence: EvidenceBundle = {
  schema_version: "1.0.0",
  engagement_id: "0",
  milestone_idx: 0,
  submitted_at: "2026-12-01T00:00:00.000Z",
  links: [{ url: REPO, type: "repo" }],
};

function fetchedOf(ok = true): FetchedEvidence[] {
  return [{ url: REPO, type: "repo", fetched: ok, public: ok, content: "Repository: egekoca/SprintOS" }];
}

function draftOf(count: number): Draft {
  return {
    advisory_score: 70,
    recommendation: "RevisionSuggested",
    criteria: Array.from({ length: count }, (_, i) => ({
      id: `c${i + 1}`,
      text: `Criterion number ${i + 1} the judges fixed before submissions opened`,
      verdict: "partially_met",
      score: 60,
      confidence: "medium",
      supporting_links: [REPO],
      rationale: "Some of it is shown.",
    })),
    evidence: [],
    missing_information: [],
  };
}

/* ------------------------------------------------- the schema sent upstream */

test("the model may return exactly as many assessments as the rubric has criteria", () => {
  const schema = modelOutputSchema(12, false) as unknown as { properties: { criteria: { maxItems: number } } };

  // Twelve criteria, twelve slots: a judging rubric is not capped at the
  // SOW's five, and the model still gets no room to invent a thirteenth.
  assert.equal(schema.properties.criteria.maxItems, 12);
});

test("security findings are asked for only when source was read", () => {
  const withSource = modelOutputSchema(3, true) as unknown as { required: readonly string[] };
  const withoutSource = modelOutputSchema(3, false) as unknown as {
    required: readonly string[];
    properties: { security_findings?: unknown };
  };

  assert.ok(withSource.required.includes("security_findings"));
  assert.ok(!withoutSource.required.includes("security_findings"));
  assert.equal(withoutSource.properties.security_findings, undefined);
});

test("every security finding must name a file, by the schema and not by convention", () => {
  const schema = modelOutputSchema(1, true) as unknown as {
    properties: { security_findings: { items: { required: readonly string[] } } };
  };

  // A finding nobody can point at is a guess about somebody's code.
  assert.ok(schema.properties.security_findings.items.required.includes("path"));
});

test("room to write grows with the rubric rather than truncating a long one", () => {
  // The fixed 4,000 was measured against a four-criterion milestone. Twenty
  // rationales do not fit in it, and a truncated answer is a parse failure.
  assert.ok(outputBudget(4_000, 20, false) > 4_000);
  assert.ok(outputBudget(4_000, 20, true) > outputBudget(4_000, 20, false));
  // A configured ceiling above the floor still wins.
  assert.equal(outputBudget(40_000, 2, false), 40_000);
});

/* ------------------------------------------------------- what is kept, what is dropped */

test("a finding with no file path is dropped rather than failing the whole report", () => {
  const kept = securityOf(
    {
      ...draftOf(1),
      security_findings: [
        { kind: "leaked_secret", severity: "high", path: "backend/.env", detail: "A live API token is committed." },
        { kind: "other", severity: "low", path: "   ", detail: "Something felt off." },
      ],
    },
    true,
  );

  assert.equal(kept.findings.length, 1);
  assert.equal(kept.findings[0]?.path, "backend/.env");
});

test("an empty findings list is recorded as read-and-noticed-nothing, with how much was read", () => {
  const partial = securityOf({ ...draftOf(1), security_findings: [] }, false);

  assert.equal(partial.source_reviewed, true);
  assert.deepEqual(partial.findings, []);
  // The honest half: a budget cut the read short, so "nothing found" covers
  // only what fit.
  assert.equal(partial.read_fully, false);
});

/* ---------------------------------------------------------- what the report carries */

test("a report that read no source carries no security field at all", () => {
  const report = assembleReport({
    draft: draftOf(1),
    criteria: criteriaOf(1),
    evidence,
    fetched: fetchedOf(),
    model: "gpt-5.6",
    reportId: "11111111-1111-4111-8111-111111111111",
    generatedAt: "2026-12-01T00:00:00.000Z",
  });

  // Absent, not empty. An empty list would read as "code was opened and
  // nothing was noticed", which a standard review never earned.
  assert.equal("security" in report, false);
});

test("security notes are inside the report hash, so they cannot be edited in or out afterwards", () => {
  const base = {
    draft: draftOf(1),
    criteria: criteriaOf(1),
    evidence,
    fetched: fetchedOf(),
    model: "gpt-5.6",
    reportId: "11111111-1111-4111-8111-111111111111",
    generatedAt: "2026-12-01T00:00:00.000Z",
  };

  const clean = assembleReport({ ...base, security: { source_reviewed: true, read_fully: true, findings: [] } });
  const flagged = assembleReport({
    ...base,
    security: {
      source_reviewed: true,
      read_fully: true,
      findings: [{ kind: "install_hook", severity: "medium", path: "package.json", detail: "A postinstall script runs on install." }],
    },
  });

  assert.notEqual(clean.report_hash, flagged.report_hash);
  assert.equal(flagged.security?.findings.length, 1);
});

test("a twelve-criterion judging report satisfies the report schema", () => {
  const report = assembleReport({
    draft: draftOf(12),
    criteria: criteriaOf(12),
    evidence,
    fetched: fetchedOf(),
    model: "gpt-5.6",
    reportId: "11111111-1111-4111-8111-111111111111",
    generatedAt: "2026-12-01T00:00:00.000Z",
  });

  assert.equal(AdvisoryReport.parse(report).criteria.length, 12);
});

/* ------------------------------------------- the wiring, with the model stubbed out */

interface Stub {
  instructions: string;
  schema: { required: readonly string[] };
}

/** Answer one `generateReport` call without touching the network. */
async function withStubbedModel(
  answer: Record<string, unknown>,
  run: () => Promise<unknown>,
): Promise<Stub> {
  const realFetch = globalThis.fetch;
  const realKey = process.env.OPENAI_API_KEY;
  let seen: Stub | null = null;

  process.env.OPENAI_API_KEY = "test-key";
  globalThis.fetch = (async (_url: string, init?: { body?: string }) => {
    const payload = JSON.parse(init?.body ?? "{}") as {
      instructions: string;
      text: { format: { schema: { required: readonly string[] } } };
    };
    seen = { instructions: payload.instructions, schema: payload.text.format.schema };
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({ status: "completed", output_text: JSON.stringify(answer) }),
    };
  }) as unknown as typeof fetch;

  try {
    await run();
  } finally {
    globalThis.fetch = realFetch;
    if (realKey === undefined) delete process.env.OPENAI_API_KEY;
    else process.env.OPENAI_API_KEY = realKey;
  }

  assert.ok(seen, "the stubbed model was never called");
  return seen as Stub;
}

test("a deep review whose repository could not be read is never asked for security notes", async () => {
  const answer = { ...draftOf(1), missing_information: [] };
  delete (answer as { security_findings?: unknown }).security_findings;

  let produced: AdvisoryReport | null = null;
  const call = await withStubbedModel(answer, async () => {
    produced = await generateReport({
      criteria: criteriaOf(1),
      evidence,
      deepSource: true,
      // Fetched, but not as a readable repository: nothing to open.
      fetcher: async () => fetchedOf(false),
    });
  });

  // No code was read, so the security prompt was never sent and the report
  // carries no security field — a deep review of an unreadable repository is
  // not evidence of anything about its code.
  assert.ok(!call.instructions.includes(SECURITY_PROMPT));
  assert.ok(!call.schema.required.includes("security_findings"));
  assert.equal("security" in (produced as unknown as AdvisoryReport), false);
});

test("a deep review that did read source is asked for security notes and carries them", async () => {
  const answer = {
    ...draftOf(1),
    security_findings: [
      { kind: "leaked_secret", severity: "high", path: "app/index.ts", detail: "A live token is committed." },
    ],
  };

  let produced: AdvisoryReport | null = null;
  const call = await withStubbedModel(answer, async () => {
    produced = await generateReport({
      criteria: criteriaOf(1),
      evidence,
      deepSource: true,
      fetcher: async () => fetchedOf(true),
      sourceFetcher: async () => ({
        owner: "egekoca", repo: "SprintOS", ref: "main", omitted: [], treeTruncated: false,
        files: [{ path: "app/index.ts", content: "example" }],
      }),
    });
  });

  assert.ok(call.instructions.includes(SECURITY_PROMPT));
  assert.ok(call.schema.required.includes("security_findings"));

  const report = produced as unknown as AdvisoryReport;
  assert.equal(report.security?.findings[0]?.kind, "leaked_secret");
  assert.equal(report.security?.findings[0]?.path, "app/index.ts");

  // And the finding changed no score: the judges' rubric decides that.
  assert.equal(report.advisory_score, 70);
  assert.equal(report.criteria[0]?.score, 60);
});

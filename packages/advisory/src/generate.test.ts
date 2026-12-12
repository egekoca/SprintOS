import { test } from "node:test";
import assert from "node:assert/strict";
import { assembleReport, renumbered, verifyReportHash } from "./generate.ts";
import { DISCLAIMER } from "@sprintos/schemas";
import type { CriteriaDocument, EvidenceBundle } from "@sprintos/schemas";
import type { FetchedEvidence } from "./fetch.ts";
import type { Draft } from "./validate.ts";

const criteria: CriteriaDocument = {
  schema_version: "1.0.0",
  engagement_id: "0",
  milestone_idx: 0,
  title: "Soroban settlement contract",
  criteria: [{ id: "c1", text: "Deployed to testnet" }],
};

const evidence: EvidenceBundle = {
  schema_version: "1.0.0",
  engagement_id: "0",
  milestone_idx: 0,
  submitted_at: "2026-08-24T10:00:00.000Z",
  links: [{ url: "https://github.com/egekoca/SprintOS", type: "repo" }],
};

const fetched: FetchedEvidence[] = [
  { url: "https://github.com/egekoca/SprintOS", type: "repo", fetched: true, public: true, content: "Repository: egekoca/SprintOS" },
];

function assemble(score: number) {
  const draft: Draft = {
    advisory_score: score,
    recommendation: "ReadyForReview",
    criteria: [
      { id: "c1", text: "Deployed to testnet", verdict: "met", confidence: "high", supporting_links: [fetched[0]!.url], rationale: "The contract id resolves on the explorer." },
    ],
    evidence: [],
    missing_information: [],
  };
  return assembleReport({
    draft, criteria, evidence, fetched, model: "gpt-5.6",
    reportId: "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
    generatedAt: "2026-08-24T12:00:00.000Z",
  });
}

test("an assembled report is always non-binding", () => {
  assert.equal(assemble(92).binding, false);
});

test("the disclaimer is written by the module, not the model", () => {
  assert.equal(assemble(92).disclaimer, DISCLAIMER);
});

test("even a perfect score produces a non-binding report", () => {
  const perfect = assemble(100);
  assert.equal(perfect.advisory_score, 100);
  assert.equal(perfect.binding, false);
  assert.match(perfect.disclaimer, /cannot approve a milestone/i);
});

test("the report hash verifies", () => {
  assert.ok(verifyReportHash(assemble(92)));
});

test("tampering with a stored report breaks its hash", () => {
  const tampered = { ...assemble(50), advisory_score: 100 };
  assert.equal(verifyReportHash(tampered), false);
});

test("the same inputs always produce the same hash", () => {
  assert.equal(assemble(92).report_hash, assemble(92).report_hash);
});

test("a report carries no field that could authorize anything", () => {
  const report = assemble(100) as unknown as Record<string, unknown>;
  for (const forbidden of ["signature", "authorization", "approved", "release", "transaction", "secret_key"]) {
    assert.equal(report[forbidden], undefined, `report must not carry a ${forbidden} field`);
  }
});

test("the report uses the post-creation evidence engagement id", () => {
  const report = assembleReport({
    draft: {
      advisory_score: 92,
      recommendation: "ReadyForReview",
      criteria: [
        { id: "c1", text: "Deployed to testnet", verdict: "met", confidence: "high", supporting_links: [fetched[0]!.url], rationale: "Verified." },
      ],
      evidence: [],
      missing_information: [],
    },
    criteria: { ...criteria, engagement_id: "draft:before-chain" },
    evidence: { ...evidence, engagement_id: "42" },
    fetched,
    model: "gpt-5.6",
    reportId: "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
    generatedAt: "2026-08-24T12:00:00.000Z",
  });
  assert.equal(report.engagement_id, "42");
});

/* A deep review reads far more than a README, so the model writes longer:
   longer rationales, longer notes on what is missing. The report schema caps
   those, and a cap reached while assembling used to throw — which the public
   Review API could only answer as a 500, discarding a model call that had
   already been paid for and had nothing wrong with its judgement. */

test("a rationale longer than the schema allows is trimmed, not thrown away", () => {
  const draft: Draft = {
    advisory_score: 70,
    recommendation: "RevisionSuggested",
    criteria: [
      {
        id: "c1",
        text: "Deployed to testnet",
        verdict: "partially_met",
        confidence: "medium",
        supporting_links: [fetched[0]!.url],
        rationale: "x".repeat(900),
      },
    ],
    evidence: [],
    missing_information: [],
  };

  const report = assembleReport({
    draft, criteria, evidence, fetched, model: "gpt-5.6",
    reportId: "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
    generatedAt: "2026-08-24T12:00:00.000Z",
  });

  assert.ok(report.criteria[0]!.rationale.length <= 600);
  assert.ok(report.criteria[0]!.rationale.endsWith("…"), "a trimmed rationale says it was trimmed");
});

test("a long missing-information note is trimmed, and a long list is capped", () => {
  const draft: Draft = {
    advisory_score: 40,
    recommendation: "RevisionSuggested",
    criteria: [
      {
        id: "c1",
        text: "Deployed to testnet",
        verdict: "cannot_verify",
        confidence: "low",
        supporting_links: [],
        rationale: "Nothing shows it.",
      },
    ],
    evidence: [],
    missing_information: [...Array(30)].map(() => "y".repeat(450)),
  };

  const report = assembleReport({
    draft, criteria, evidence, fetched, model: "gpt-5.6",
    reportId: "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
    generatedAt: "2026-08-24T12:00:00.000Z",
  });

  assert.ok(report.missing_information.length <= 20);
  for (const note of report.missing_information) assert.ok(note.length <= 300);
});

test("a criterion citing the same link repeatedly still produces a report", () => {
  const draft: Draft = {
    advisory_score: 70,
    recommendation: "ReadyForReview",
    criteria: [
      {
        id: "c1",
        text: "Deployed to testnet",
        verdict: "met",
        confidence: "high",
        supporting_links: [...Array(9)].map(() => fetched[0]!.url),
        rationale: "The contract id resolves on the explorer.",
      },
    ],
    evidence: [],
    missing_information: [],
  };

  const report = assembleReport({
    draft, criteria, evidence, fetched, model: "gpt-5.6",
    reportId: "3f2504e0-4f89-41d3-9a0c-0305e82c3301",
    generatedAt: "2026-08-24T12:00:00.000Z",
  });

  /* Repeats are one citation, not nine, and the cap is never reached by
     saying the same thing again. */
  assert.deepEqual(report.criteria[0]!.supporting_links, [fetched[0]!.url]);
});

/* The prompt numbers the criteria and asks for the bracketed id. When the
   answer comes back keyed by the number instead, the assessment is sound and
   only the label is wrong — and a 422 over a naming slip costs a caller a
   review they paid for. */

test("an answer keyed by the list number is placed, not refused", () => {
  const twoCriteria: CriteriaDocument = {
    schema_version: "1.0.0",
    engagement_id: "0",
    milestone_idx: 0,
    title: "Hackathon rubric",
    criteria: [
      { id: "technical", text: "Technical execution" },
      { id: "stellar_use", text: "Stellar use" },
    ],
  };

  const draft: Draft = {
    advisory_score: 70,
    recommendation: "ReadyForReview",
    criteria: [
      { id: "2", text: "Stellar use", verdict: "met", confidence: "high", supporting_links: [], rationale: "Soroban throughout." },
      { id: "1", text: "Technical execution", verdict: "met", confidence: "high", supporting_links: [], rationale: "Tested." },
    ],
    evidence: [],
    missing_information: [],
  };

  renumbered(draft, twoCriteria);

  /* Read as the position in the list the prompt printed — which is the only
     thing the number could have meant — so order does not matter. */
  assert.equal(draft.criteria[0]!.id, "stellar_use");
  assert.equal(draft.criteria[1]!.id, "technical");
});

test("a rubric that numbers its own criteria is left alone", () => {
  /* Here "1" is a real criterion id, so the numbers are not a slip and
     renaming them would assign one criterion's assessment to another. */
  const numberedRubric: CriteriaDocument = {
    schema_version: "1.0.0",
    engagement_id: "0",
    milestone_idx: 0,
    title: "Hackathon rubric",
    criteria: [
      { id: "1", text: "Technical execution" },
      { id: "2", text: "Stellar use" },
    ],
  };

  const draft: Draft = {
    advisory_score: 70,
    recommendation: "ReadyForReview",
    criteria: [
      { id: "2", text: "Stellar use", verdict: "met", confidence: "high", supporting_links: [], rationale: "Soroban." },
      { id: "1", text: "Technical execution", verdict: "met", confidence: "high", supporting_links: [], rationale: "Tested." },
    ],
    evidence: [],
    missing_information: [],
  };

  renumbered(draft, numberedRubric);

  assert.equal(draft.criteria[0]!.id, "2");
  assert.equal(draft.criteria[1]!.id, "1");
});

test("a partial or mismatched numbering is left for validation to refuse", () => {
  const draft: Draft = {
    advisory_score: 70,
    recommendation: "ReadyForReview",
    criteria: [
      { id: "1", text: "Deployed to testnet", verdict: "met", confidence: "high", supporting_links: [], rationale: "Yes." },
      { id: "7", text: "Invented", verdict: "met", confidence: "high", supporting_links: [], rationale: "No." },
    ],
    evidence: [],
    missing_information: [],
  };

  /* Two answers against a one-criterion rubric: nothing here can be placed
     with confidence, so nothing is. */
  renumbered(draft, criteria);

  assert.equal(draft.criteria[0]!.id, "1");
  assert.equal(draft.criteria[1]!.id, "7");
});

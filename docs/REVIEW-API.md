# SprintOS Review API

Send one project and the organizer's criteria per request. The report is advisory.
`report.binding` is always false. A judge makes the decision. The API has no
wallet, settlement call or way to release funds. For batch sizing and pilot
calibration, see the [StelHacks guide in Turkish](STELHACKS-PILOT.md).

## Try the response format

```sh
curl https://sprintos.xyz/api/v1/review/demo
```

The keyless demo returns a fixed legacy `report` without live usage or evaluation
metadata. Its score is 82 and its hash is
`sha256:4652f8319e9fc2fb21ad8ffb866309f141c95ee089cf7441b009bf581de2f87e`.
Regenerate the fixture with `pnpm --filter @sprintos/advisory fixtures`.

## Submit a project

Keys are issued directly and displayed once. Keep the bearer key on the partner
backend. Each key has its own hourly quota, defaulting to 20. For events, size
the quota for both passes and retries before the judging window opens.

```http
POST /api/v1/review
Authorization: Bearer sk_...
Content-Type: application/json

{
  "title": "Payments challenge — developer tools",
  "outcome": "A developer can integrate and test a payment flow.",
  "criteria": [
    { "id": "technical", "text": "Implements payment validation and handles errors.", "weight_bps": 6500, "evidence_type": "source" },
    { "id": "docs", "text": "Explains how to reproduce a successful payment.", "weight_bps": 3500, "evidence_type": "repo" }
  ],
  "evidence_links": [{ "url": "https://github.com/owner/repository", "type": "repo" }],
  "note": "Project description supplied by the team.",
  "kind": "deep"
}
```

- The JSON body is limited to 32,768 bytes. Supply a title (1–200 characters),
  optional outcome (1–500) and optional team note (up to 2,000). The model
  receives the note as untrusted context. A note alone cannot support a score.
- Supply 1–40 criteria with distinct IDs (1–100 characters, compared ignoring
  case and surrounding brackets) and text (4–500). Give a specific observable
  test, including what a partial result looks like.
- Omit all weights to keep weighting on the partner side. Alternatively supply
  integer `weight_bps` on every criterion, totaling 10,000. The model never
  sees weights. The service applies them by ID after checking the output.
- Supply 1–5 public HTTPS links on port 443, each up to 2,048 characters,
  typed as `repo`, `commit`, `pull_request`, `test_result`, `docs` or `demo`.
  Avoid credentials and private query parameters. Redirects are refused.
  A demo contributes page text. The service cannot watch a video, interact
  with an app or run a test suite.
- Optional criterion `evidence_type` requires a quote from a link carrying
  that type. The additional value `source` requires a quote in a code file
  actually read from a GitHub repo link. The [extension list](../packages/advisory/src/source.ts)
  determines eligible files. A README cannot satisfy this requirement. Use
  a root repo URL or `/tree/<commit-sha>` to pin the review to a known revision.

## Choose how much to read

| API kind | Default model | Source mode | Files the model sees | Source text budget |
| --- | --- | --- | ---: | ---: |
| `standard` (default) | GPT-6 Luna | `deep` with a GitHub token, else `none` | 60 | 80,000 characters, up to 12,000 per file |
| `deep` | GPT-6.2 Sol | `deep` | 60 | 80,000 characters, up to 12,000 per file |

Use `standard` to rank the whole pool and `deep` for the finalists. Both read the same
code. The larger model costs about 13 times more per project, so it goes where a wrong
score changes who wins.

Each project is read three times and every criterion takes the reading with the middle
score. A criterion that most readings could not verify stays unverified. The prompt is
stored after the first reading, so the other two are billed at the cached rate.

The budget is split between repositories. The README and package manifest come
first. Contracts and services, screens, and tests then take turns, and files that mention what
the criteria ask about go ahead of the rest. Settings, licences and generated files come last. Source retrieval stops after 45 seconds. An unreadable tree can still yield a
metadata report. With a GitHub token, files arrive in batches of up to 40 per request, and
the fixed risk checks read up to 200 files that the model never sees.

`SPRINTOS_REVIEW_STANDARD_SOURCE` can be `none`, `sample` (4 files, 8,000 characters) or
`deep`. `SPRINTOS_REVIEW_STANDARD_MODEL`, `SPRINTOS_REVIEW_DEEP_MODEL` and
`SPRINTOS_REVIEW_STANDARD_EFFORT` (`low` or `medium`), `SPRINTOS_REVIEW_STANDARD_READINGS` and
`SPRINTOS_REVIEW_DEEP_READINGS` (1 to 5) change the routing of a deployment.
The caller cannot override the model or raise the budget.

## Read a live response

The existing [AdvisoryReport](../packages/schemas/src/report.ts) remains under
`report`. Two additional fields accompany it. This illustrative fragment omits the report.

```json
{
  "evaluation": {
    "rubric_hash": "sha256:…",
    "weighted_score": null,
    "cannot_verify": ["technical"],
    "low_confidence": ["technical"],
    "unreadable_sources": 0,
    "source_mode": "deep",
    "source_coverage": "partial",
    "integrity": { "status": "flagged", "withheld_lines": 1, "hidden_characters": 0, "places": ["README.md"] },
    "code_scan": { "files_scanned": 145, "files_listed": 162 },
    "readings": { "count": 3, "scores": { "technical": [72, 78, 74] }, "widest_spread": 6 }
  },
  "usage": {
    "inputTokens": 5000,
    "cachedInputTokens": 0,
    "cacheWriteTokens": 0,
    "outputTokens": 1200,
    "reasoningTokens": 300
  }
}
```

- Each verifiable criterion carries one submitted URL and an excerpt of 8–160
  characters in its rationale. SprintOS checks the excerpt against retrieved
  text after collapsing whitespace. A human still needs to check its relevance
  and whether the source is truthful.
- Scores 0–24 indicate contradictory evidence, 25–79 partial delivery and 80–100
  complete delivery. Missing proof, an unsupported quote or the wrong source type
  produces `cannot_verify`, low confidence and no citation. **Exclude these rows
  from ranking.** The integer score of 0 on these rows is a
  placeholder, chosen so that hiding evidence never beats showing it. A consumer that sums all scores must check the verdict first.
- `evaluation.weighted_score` is the sum of criterion score × weight divided by
  10,000. It is null if weights are absent or any criterion is unverifiable.
  StelHacks already weights on its own scale. Apply weights once.
- `advisory_score` is the rounded unweighted mean including any placeholders,
  capped at 89 unless all criteria are met. `ReadyForReview` requires every
  criterion to be met with medium or high confidence. Other reports carry
  `RevisionSuggested`. Neither is a selection decision.
- `report_hash` covers only the report. `rubric_hash` covers the validated,
  ordered criteria including optional weights and evidence types. Keep the
  original request and response together on the partner side if needed for
  auditing. A hash alone does not authenticate the issuer.
- `readings.scores` lists what each reading gave a criterion, `null` where it could not verify it.
  `count` is below 3 when a later reading failed. Send a wide `widest_spread` to a judge.
- `usage` adds up every reading and can be null. Cache writes are billed at 1.25 times the input rate. Output already
  includes reasoning tokens. Cached inputs are a subset of input tokens.
  Use provider billing to account for failed calls.
- `integrity.status` is `clean`, `flagged` when text that tries to steer a review or
  hidden characters were removed before the model read them, or `compromised` when the
  answer failed its control question. A compromised report has every score withheld.
  Send it to a judge. The same warning opens `report.missing_information`.
- `source_coverage` is `not_requested`, `unavailable`, `partial` or `full`.
  If no repository files were opened, `report.security` is absent.

## Source risk notes

Findings that start with "Automatic check." come from fixed rules and not from the model,
which cannot remove them. The rules behind both are in the
[security protocols (Türkçe)](REVIEW-SECURITY-PROTOCOLS.md).

When files are read, security notes sit beside the rubric. Findings must name a
path that was read. The score calculation ignores findings.

```json
{
  "source_reviewed": true,
  "read_fully": false,
  "findings": [
    { "kind": "install_hook", "severity": "medium", "path": "package.json", "detail": "Review the postinstall script before installing." }
  ]
}
```

Supported kinds are `leaked_secret`, `destructive_command`, `install_hook`,
`obfuscated_code`, `unexpected_network_call`, `dependency_risk` and `other`.
The service reads text without executing code. An empty list gives no assurance
of safety. Skipped files, truncation or an incomplete listing limit coverage.
Treat risk notes as leads for a human reviewer and render report text as plain text.

## Capacity, errors and data

Use up to five parallel workers per key. Honor `Retry-After` for 409 (all slots
busy), 429 (hourly quota) and transient 503 responses. Limit retries and avoid
resubmitting completed projects. Repeating a request can incur another charge.
400 means invalid input, 401 invalid credentials, 413 oversized body and 422
unreadable evidence or invalid model output. If every link is unreadable the
service skips the model. Route unresolved cases to a judge.

Use a dedicated public-only `SPRINTOS_GITHUB_PUBLIC_TOKEN` for larger runs.
For multiple instances configure both `SPRINTOS_REDIS_REST_URL` and
`SPRINTOS_REDIS_REST_TOKEN` on every instance. Without them quotas are local.
The shared limiter uses a key hash, hourly counter and expiring job IDs. A
configured but unavailable quota service prevents paid calls.

The partner console tracks daily call counts, outcomes, kinds and last activity.
Those counters can undercount across instances. SprintOS does not persist
submission bodies, evidence links, criteria or reports for this endpoint.
Public evidence and submitted context go to the configured model provider
with `store: false`. Check provider retention terms before sending sensitive
material. See [security](SECURITY.md) for the trust boundaries.

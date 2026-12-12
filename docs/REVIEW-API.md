# SprintOS Review API

A hackathon judging a submission against a fixed rubric is the same shape
of problem as a grant programme reviewing a milestone: a small set of
written criteria, a handful of public evidence links, and a reviewer who
has to form an opinion. This API wraps SprintOS's advisory pipeline for a
platform that is not running a SprintOS engagement at all.

## The guarantee this API makes

The response is a score, a per-criterion checklist and a recommendation —
never a decision. Nothing this endpoint returns can approve a submission,
rank one out, or move a payment. It is the same non-binding advisory report
`/api/advisory` produces for a SprintOS milestone, with the same disclaimer
field locked to `"binding": false`. A human at the calling platform reads
it the way a SprintOS reviewer does: as an aid, never an answer.

## Try it without a key

```
curl https://sprintos-ai.vercel.app/api/v1/review/demo
```

No Bearer token, no wallet, no account — this returns exactly the report
`POST /api/v1/review` would produce for the example request below, generated
from a fixed draft rather than a live model call. Same input, same
`report_id`, same `generated_at`, same `report_hash` every time:
`sha256:4652f8319e9fc2fb21ad8ffb866309f141c95ee089cf7441b009bf581de2f87e`,
score 82, `ReadyForReview`. `pnpm --filter @sprintos/advisory fixtures`
regenerates it byte for byte — see `packages/advisory/src/demo-fixture.ts`
and `packages/advisory/fixtures/04-api-demo.report.json`.

## Getting a key

Keys are issued directly, not through self-serve signup — open a
conversation with the SprintOS team. Each key is shown once, at mint time,
and is not retrievable afterward; a lost key means a new one. Each key also
carries its own per-hour rate limit, set when it is minted — a platform
judging a batch of hackathon submissions in one sitting gets a ceiling
sized for that, not a one-size-fits-all default.

## Calling it

```
POST /api/v1/review
Authorization: Bearer sk_...
Content-Type: application/json

{
  "title": "Hackathon submission rubric",
  "outcome": "A complete, judgeable submission",
  "criteria": [
    { "id": "c1", "text": "Project has a public repository with a README" },
    { "id": "c2", "text": "Project demonstrates a working demo" }
  ],
  "evidence_links": [
    { "url": "https://github.com/...", "type": "repo" },
    { "url": "https://youtube.com/...", "type": "demo" }
  ],
  "kind": "standard"
}
```

- `criteria`: 1–40 entries, each a short written check. Higher than the
  five an engagement's milestone allows, deliberately: a hackathon's judges
  fix their rubric before any project is submitted and cannot trim it to
  suit an API, so capping it would silently drop criteria they committed to.
- `evidence_links`: 1–5 public `https://` URLs, each typed as one of
  `repo`, `commit`, `pull_request`, `test_result`, `docs`, `demo`.
- `kind`: `"standard"` (default) or `"deep"` — standard reads each link's
  public metadata (a repository's description, README, recent commits);
  deep additionally reads the repository's actual file tree and source,
  in priority order (entry points and contracts first, then tests, then
  everything else) until a size budget is reached, and asks the model to
  think harder over what it read. Source is read, never executed — see
  `docs/SECURITY.md`. Materially more expensive per call; size a key's rate
  limit with that in mind for a run over many submissions.
- Rate limited per key at whatever ceiling was set when the key was
  minted (20/hour by default), and at most five requests in flight per key
  at once. A sixth concurrent request gets `409` with a `retry-after`; the
  limit is there to stop one key opening unlimited model calls, not to
  serialise a batch, which is why it is five rather than one.

Response is `{ "report": AdvisoryReport }` — the same schema documented in
`packages/schemas/src/report.ts`, including `report_hash` so a stored copy
can be checked for tampering later.

## Reading the source for risk

A `deep` review reads the repository's own files, so it can also report what
a person about to clone and run a stranger's submission would want to know
first. That comes back as `report.security`:

```json
"security": {
  "source_reviewed": true,
  "read_fully": false,
  "findings": [
    {
      "kind": "leaked_secret",
      "severity": "high",
      "path": "backend/.env.local",
      "detail": "A live API token is committed at line 3."
    }
  ]
}
```

`kind` is one of `leaked_secret`, `destructive_command`, `install_hook`,
`obfuscated_code`, `unexpected_network_call`, `dependency_risk`, `other`.
Every finding names the file it was read in; a finding nobody can point at is
a guess about somebody's code, and those are dropped rather than reported.

Three things this is not, and all three matter:

1. **Not a scan.** Nothing is executed, installed, built or sandboxed. The
   source is read as text, the same way the criteria assessment reads it.
   Somebody who needs an audit still needs an audit.
2. **Not a verdict.** Findings never move `advisory_score` and never change a
   criterion's verdict. Your rubric is yours; a security note sits beside the
   score so nobody has to re-weight their rubric to see it.
3. **Not a clean bill of health.** `"findings": []` means nothing was noticed
   in what was read — a far weaker claim than safety. `read_fully` tells you
   whether the whole tree even fit in the budget; when it is `false`, the
   findings cover only the part that was read.

The field is **absent entirely** on a `standard` review, and on a `deep`
review whose repository could not be read. That is deliberate: a report that
never opened a line of code must not be mistakable for one that opened it and
found nothing.

Each entry in `report.criteria` carries both a categorical `verdict` and a
`score` from 0 to 100 for that criterion alone — unweighted by how important
it is relative to the others, since a caller who already weights its own
rubric (judges scoring one track against another, say) does that arithmetic
itself rather than trusting a second implementation of it here. `verdict` is
the human-readable read; `score` is the number to weight and sum.

## What we record about your calls

A count, and nothing else. For each key, per UTC day: how many calls arrived,
how many returned a report, how many were refused, how many failed on our
side, and how many asked for a deep review — plus the timestamp of the last
one. That is what the partner console reads.

No title, no criteria, no evidence links, no note, no report, no score. The
guarantee below is not weakened to make a usage report nicer to look at.

## What this is not

No submission, rubric, or evidence link is stored or anchored anywhere —
nothing here touches the Stellar network, a wallet, or a contract. If a
platform wants a public, verifiable record of a decision the way a
SprintOS engagement has one, that is a different integration (a real
engagement with an on-chain settlement), not this endpoint.

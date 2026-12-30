# Security model

## What trusts what

The contract is the authority on money and roles. Nothing else is.

The role checks in the UI are there so people don't click buttons that will
fail. They protect nothing. Every path that moves value asks Soroban to verify a
signature against the address recorded in contract storage, and that check runs
whether or not the interface agreed with it.

Advisory output is untrusted and non-binding. The package cannot import a
Stellar SDK or any signing code — CI fails the build if it tries — and the
contract accepts no score and no recommendation, so there is no argument through
which an opinion could reach a payment.

Criteria, evidence and reports are untrusted off-chain data until their schema
parses and their hash matches what the ledger recorded.

## The paths that move money

| Function | Who must sign | What it does |
| --- | --- | --- |
| `fund` | sponsor | Moves the full commitment into escrow |
| `release` | reviewer | Pays out an approved milestone |
| `claim` | builder | Recovers an already-approved payment when the reviewer never comes back for the second signature. It cannot approve work. |
| `refund` | sponsor | Reclaims an unapproved milestone after its deadline |

The contract is immutable on purpose. No admin, no upgrade path, no pause. That
buys a guarantee nobody can talk their way around, and it costs the ability to
patch a defect in place. If one is found, the answer is a new contract and a
migration, not a fix — so do not treat the testnet address as permanent.

## Fetching public evidence

External pages use HTTPS on port 443. The server checks DNS results and pins
the connection to a validated public address while keeping the original host
for TLS verification. Redirects are refused. Reads have time and byte limits.
See [OWASP SSRF prevention](https://cheatsheetseries.owasp.org/cheatsheets/Server_Side_Request_Forgery_Prevention_Cheat_Sheet.html).
Also restrict outbound connections at the network layer.

Only the fixed GitHub API origin receives `SPRINTOS_GITHUB_PUBLIC_TOKEN`.
Use a dedicated public-only credential with no private repository access.
Repository contents are fetched after metadata explicitly indicates public
visibility. The reader skips common credential files and masks recognizable
token formats. These heuristics cannot guarantee removal of every secret.

The Review API passes the team note and retrieved content as untrusted JSON
data. The model has no tools. Returned source indices are resolved locally
and quotations are checked against actual text. A matching excerpt may still
be misleading or irrelevant. Keep a human reviewer in the loop and treat all
returned text as untrusted. See [OWASP prompt injection prevention](https://cheatsheetseries.owasp.org/cheatsheets/LLM_Prompt_Injection_Prevention_Cheat_Sheet.html).

## Deep review reads source, never runs it

The full list of review protocols, each tied to the test that proves it, is in
[REVIEW-SECURITY-PROTOCOLS.md (Türkçe)](REVIEW-SECURITY-PROTOCOLS.md).

Deep review and opt-in standard sampling read a submitted repository's actual file tree and
file contents through GitHub's API — more of a hackathon or milestone's real
code, not only its README. Everything that comes back is still exactly the
same kind of untrusted text as any other fetched evidence: no `git clone`, no
package install, no build step, and no code execution of any kind. The
advisory package cannot import `node:child_process`, call `eval`, construct a
`Function` from a string, or run anything through `node:vm` — CI fails the
build if it tries, the same enforcement that already covers the Stellar SDK
boundary (`scripts/check-boundaries.mjs`). A hostile submission can at most
make its own source say something unpleasant to the model; it still cannot
make anything run.

## API controls

The authenticated [Review API](REVIEW-API.md) enforces a 32 KiB request limit
and uses per-key hourly counters and five expiring concurrent leases. Use the
shared Redis REST settings on distributed deployments. Redis receives quota
metadata only. Each completion releases its own lease. The partner console's
daily counts are informational and independent of admission control.

In-app milestone advisory generation separately uses same-origin checks and
in-process rate limiting.

## The one advisory CI is told to pass over

`pnpm audit --prod --audit-level=high` runs on every CI job and the build is
expected to be green. One advisory is excepted, in `pnpm.auditConfig.ignoreGhsas`:

**GHSA-mrhx-c7xc-m3w5 — zod, patched in >= 4.6.6.**

This project's own code is on zod 4.6.7 and is not affected. The finding is
against zod 3.22.4 and 3.25.76, reached only through the wallet kit:

```
@jsr/creit-tech__stellar-wallets-kit > @reown/appkit > @reown/appkit-wallet > zod
@jsr/creit-tech__stellar-wallets-kit > @reown/appkit > @reown/appkit-utils
  > @base-org/account > @coinbase/cdp-sdk > zod
```

There is no fix to apply. The patched range is a different major, and an
override forcing zod 4 onto a package written against zod 3 would break it
rather than secure it — the overrides table pins `zod@4` for exactly that
reason, leaving the 3.x tree alone. Closing this needs `@reown/appkit` and
`@coinbase/cdp-sdk` to move, not us.

The exception is written against the advisory id, not the package: a different
zod advisory still fails the build. Check on every dependency bump of the
wallet kit whether it can be removed — it is a note about somebody else's
dependency tree, not a decision about ours, and it should not outlive them.

## Operational checklist

- Keep `pnpm audit --prod --audit-level=high` and every CI job green, and
  re-test the one exception above whenever the wallet kit moves.
- Deploy only optimized WASM built from the reviewed commit, and check the hash
  against the deployed contract (see [ARCHITECTURE.md](ARCHITECTURE.md)).
- Verify the configured SAC and contract id after every deployment.
- Use a persistent shared document store anywhere but local development.
- Watch contract events and storage TTLs.
- Test what happens when the reviewer disappears, when a trustline is frozen,
  and when testnet resets.

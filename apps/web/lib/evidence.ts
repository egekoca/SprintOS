import deployment from "./stellar/deployment.json" with { type: "json" };

/**
 * The evidence packet, as data.
 *
 * Section 6 of the Statement of Work asks for evidence that is "clear,
 * verifiable, and easy to review by the Ambassador Chapter Lead with minimal
 * technical expertise", and section 6.2 has them tick present / partial /
 * missing per deliverable. This file is that packet: every requirement the SOW
 * names, what satisfies it, and where to look.
 *
 * It is written once and read twice — the `/evidence` page renders it for
 * someone with a browser, and `pnpm evidence:doc` renders the same content into
 * `docs/EVIDENCE.md` for someone reading the repository. Keeping one source
 * means the live page and the committed document cannot drift apart, which for
 * an evidence pack is the whole point.
 *
 * `todo` is deliberately visible rather than quietly omitted. An evidence pack
 * that hides its own gaps is worth less than one that names them.
 */

export type EvidenceStatus = "done" | "partial" | "todo";

export interface EvidenceRef {
  label: string;
  href: string;
}

export interface EvidenceItem {
  /** What the SOW asks for, in its own terms. */
  requirement: string;
  status: EvidenceStatus;
  /** What exists, and where. */
  detail: string;
  refs?: EvidenceRef[];
}

export interface EvidenceSection {
  id: string;
  title: string;
  budget: string;
  /** The SOW's own description of the evidence for this deliverable. */
  asked: string;
  items: EvidenceItem[];
}

const REPO = "https://github.com/egekoca/SprintOS";
const file = (path: string) => `${REPO}/blob/main/${path}`;

export const APP_URL = (process.env.NEXT_PUBLIC_APP_URL ?? "").replace(/\/+$/, "");

const DEPLOYMENT_CONTRACT_EXPLORER = `https://stellar.expert/explorer/testnet/contract/${deployment.settlementContractId}`;

export const DEPLOYMENT = {
  network: "Stellar testnet",
  contractId: deployment.settlementContractId,
  contractExplorer: DEPLOYMENT_CONTRACT_EXPLORER,
  usdcSacId: deployment.usdcSacId,
  usdcExplorer: `https://stellar.expert/explorer/testnet/contract/${deployment.usdcSacId}`,
  repository: REPO,
  deployedAt: deployment.deployedAt,
} as const;

export const SECTIONS: EvidenceSection[] = [
  {
    id: "d1",
    title: "Deliverable 1 — Milestone settlement on Stellar testnet",
    budget: "1,700 USD",
    asked:
      "GitHub repository, deployed contract ID, deployment scripts, testnet transaction hashes, explorer links, and automated test results.",
    items: [
      {
        requirement:
          "One project admin (the sponsoring wallet), one builder, optional additional admin/reviewer wallets, testnet USDC, and up to three milestones per engagement.",
        status: "done",
        detail:
          "The sponsoring wallet is the first project admin and always has reviewer authority. The builder is the only separate required role; additional admin/reviewer wallets are optional. MAX_MILESTONES is 3 and create_engagement rejects a fourth.",
        refs: [
          { label: "types.rs", href: file("contracts/settlement/src/types.rs") },
          { label: "test_max_three_milestones", href: file("contracts/settlement/src/test/happy.rs") },
        ],
      },
      {
        requirement:
          "Each milestone carries a title, acceptance criteria, an allocated amount, a delivery deadline, and a current status.",
        status: "done",
        detail:
          "All five live in the Milestone struct. The criteria text stays off chain; its SHA-256 is stored, so the wording is fixed at funding time and cannot be edited afterwards.",
        refs: [{ label: "Milestone struct", href: file("contracts/settlement/src/types.rs") }],
      },
      {
        requirement:
          "Engagement creation, funding, evidence-submitted status, manual Approve or Hold, payment release, and deadline-based refund.",
        status: "done",
        detail:
          "create_engagement, fund, submit_evidence, approve, hold, release, refund. Approve and release are two separate signatures on purpose: judging the work and moving the money are different acts.",
        refs: [{ label: "lib.rs", href: file("contracts/settlement/src/lib.rs") }],
      },
      {
        requirement:
          "Protected actions use Soroban account authorization and the standard Stellar Asset Contract interface. No custom token, wallet, or signature system.",
        status: "done",
        detail:
          "Every value-moving entrypoint calls require_auth on the role recorded in contract storage. Settlement goes through the standard Stellar Asset Contract interface: there is no token contract in this repository, no custom transfer semantics and no signature scheme of our own — the settlement crate's only dependency is soroban-sdk. The asset itself is a testnet USDC issued by this demonstration (issuer GDZZXFY56X2OALF2VUAX4BM4IB4Q6KTMREKDSMEAQ3M33LRHDDRTSHFG) rather than Circle's testnet USDC, so the demo can mint test balances and stay self-contained. A mainnet pilot would use the canonical USDC SAC; that is named as a precondition in the architecture notes, not left implicit.",
        refs: [{ label: "Security model", href: file("docs/SECURITY.md") }],
      },
      {
        requirement:
          "The contract running on testnet is the contract in this repository, and anyone can check that for themselves.",
        status: "done",
        detail:
          "Building this source produces WASM that is byte-identical to what is deployed, for both contracts the evidence touches. `contracts/settlement` is the current deployment, sha256 c40b9cd7130fe1c56ad54f57f6c8d4d452494237c80fff6a365d9569b65daab2. `contracts/settlement-v1` is the earlier deployment that engagements 0–4 settled on, sha256 3f8f93abe9f2ce9917f85472a41bc3175bc665363410f2373fa8ad9ac8fbb4ff, kept in the repository precisely so the transaction trail below stays checkable. Two commands prove either one — build locally, then fetch the deployed contract off the network and compare. Nothing in the evidence below rests on trusting that the published source is what actually runs.",
        refs: [
          { label: "How to check it", href: file("docs/ARCHITECTURE.md") },
          { label: "Deployed contract", href: DEPLOYMENT_CONTRACT_EXPLORER },
        ],
      },
      {
        requirement:
          "Tests cover successful transactions, unauthorized calls, invalid states, duplicate release attempts, incorrect amounts, and early refunds.",
        status: "done",
        detail:
          "65 tests, all six categories: test_happy_path_release · test_stranger_cannot_release and test_unsigned_release_rejected · test_release_on_pending_rejected · test_double_release_rejected · test_zero_amount_rejected and test_total_amount_overflow_is_typed · test_early_refund_rejected. Run with `cargo test --package sprintos-settlement`.",
        refs: [{ label: "test suite", href: `${REPO}/tree/main/contracts/settlement/src/test` }],
      },
      {
        requirement:
          "Evidence showing engagement creation, funding, evidence submission, human approval, Hold, release, and refund on testnet, with transaction hashes and explorer links.",
        status: "done",
        detail:
          "Two live testnet engagements are recorded and indexed from the network: #2 covers create, fund, evidence submission, human approval and release; #3 covers create, fund, evidence submission, Hold and deadline refund. Every hash below opens the corresponding Stellar Explorer transaction. Both settled on the earlier deployment CAJUEUOEP6UUNLQ65XOINCUNVBXYPOGNWZC2XZQE7HRV66KTLERPHLND, which is why that contract and its source are still published — the trail has to remain checkable, so it was never discarded when the current contract went up.",
        refs: [
          { label: "Engagement #2 public record", href: `${APP_URL || "https://sprintos-ai.vercel.app"}/e/2` },
          { label: "create #2 · 0ef5bdb8", href: "https://stellar.expert/explorer/testnet/tx/0ef5bdb8334f5c84853a4e346f5dc51f9693257c29fbd03f4997e6ad70fb5708" },
          { label: "fund #2 · e5c18614", href: "https://stellar.expert/explorer/testnet/tx/e5c1861463277b2d2408d18faecdd3fde1976d0576a91b7bcf8e520b8d1f1e02" },
          { label: "evidence #2 · 2775cd29", href: "https://stellar.expert/explorer/testnet/tx/2775cd295697ba001d5ccdfcbcc60f1b4b9c5444197ae94aeb6ac8fa717030ca" },
          { label: "approve #2 · 9085da84", href: "https://stellar.expert/explorer/testnet/tx/9085da84d543a32695089604e5fbf3a0449ebe97bb1f796061d8a10f4434ca9b" },
          { label: "release #2 · 8e368dcf", href: "https://stellar.expert/explorer/testnet/tx/8e368dcf2c2886aa3149cdb70794c954da9d2fd81a963c7d58ce8ab9eafbeb55" },
          { label: "Engagement #3 public record", href: `${APP_URL || "https://sprintos-ai.vercel.app"}/e/3` },
          { label: "create #3 · 186b71a7", href: "https://stellar.expert/explorer/testnet/tx/186b71a79c773d7baf0aefbc152ceb0c67ae9de0a3f063edb8702749012d26e2" },
          { label: "fund #3 · 36e54c1b", href: "https://stellar.expert/explorer/testnet/tx/36e54c1b72554c802700a13046957df78f29f07f4e867ab8fd01d8fa11fa230e" },
          { label: "evidence #3 · ea436df2", href: "https://stellar.expert/explorer/testnet/tx/ea436df2a395f673418e7bbf16b809b037f1c873d09865be5d0cd6b07730d824" },
          { label: "hold #3 · 83227424", href: "https://stellar.expert/explorer/testnet/tx/832274244add7e071985ba4f48bd65aa0eb45f2462cee70d0ee3422c281a511d" },
          { label: "refund #3 · ae54c14c", href: "https://stellar.expert/explorer/testnet/tx/ae54c14cba2dcf21148e5e4fe328531cb10fc4da4881042c009ace8063fd4b64" },
          { label: "demo scripts", href: `${REPO}/tree/main/scripts` },
        ],
      },
    ],
  },
  {
    id: "d2",
    title: "Deliverable 2 — Advisory review module",
    budget: "1,200 USD",
    asked:
      "Advisory report schema, three sample reports, evidence fixtures, screenshots, module tests, report versions, and report hashes.",
    items: [
      {
        requirement:
          "Up to five acceptance criteria and up to five builder-selected evidence links per milestone: repository, commit, pull request, test result, documentation page, or demo.",
        status: "done",
        detail:
          "MAX_CRITERIA and MAX_EVIDENCE are both 5 and enforced by the schema on every write to an engagement. The six evidence types are exactly the six the SOW names. The public Review API, which has no escrow behind it, reads a caller's own frozen rubric under its own higher ceiling (MAX_REVIEW_CRITERIA) — a hackathon's judges fix a dozen criteria before any project is submitted, and capping theirs at five would silently drop criteria they committed to.",
        refs: [{ label: "milestone schema", href: file("packages/schemas/src/milestone.ts") }],
      },
      {
        requirement:
          "A structured report with an advisory score, criterion checklist, supporting links, missing information, and a Ready for Review / Revision Suggested recommendation.",
        status: "done",
        detail:
          "All five fields are required by the report schema, plus a report_hash: the SHA-256 of the canonical report with the hash field removed, so a report cannot be altered after the fact without detection. A live report for engagement #2 was generated with score 25, recommendation RevisionSuggested, binding false, and hash sha256:4eb0627f170efe3775a714429a0396ce5e2b19e7f76002df027149200b2f2443.",
        refs: [
          { label: "report schema", href: file("packages/schemas/src/report.ts") },
          { label: "live report for engagement #2", href: "https://sprintos-ai.vercel.app/api/advisory?engagement_id=2&milestone_idx=0&evidence_hash=243f8ae7bbfa484711fa8522423cd36b88b64d39f5a7ba198f8d9b2ba420773e" },
        ],
      },
      {
        requirement:
          "The module runs only when requested, does not monitor repositories in the background, execute submitted code, or access private repositories.",
        status: "done",
        detail:
          "Generation happens on an explicit request from the reviewer's screen. Evidence retrieval is credential-free HTTPS with private, local and reserved addresses refused; repositories are read through the GitHub API as metadata and never cloned or run.",
        refs: [{ label: "fetch.ts", href: file("packages/advisory/src/fetch.ts") }],
      },
      {
        requirement:
          "No wallet, signing key, contract permission, or payment endpoint. Output never changes milestone state and is never used by the contract as an approval condition.",
        status: "done",
        detail:
          "The contract's ABI accepts no score and has no entrypoint an automated party can call. The boundary is also compile-enforced: a CI job fails the build if the advisory package acquires a Stellar SDK or any signing code.",
        refs: [
          { label: "check-boundaries.mjs", href: file("scripts/check-boundaries.mjs") },
          { label: "CI workflow", href: file(".github/workflows/ci.yml") },
        ],
      },
      {
        requirement:
          "A required test showing that even a score of 100 cannot release testnet USDC without the authorized human wallet.",
        status: "done",
        detail:
          "test_ai_score_100_cannot_release. The public proof page distinguishes the deterministic 100/100 test vector from live human-signed transactions: the report never enters the contract, and there is intentionally no AI payment transaction. Two companions make the point from the other side: test_ai_score_zero_does_not_block_human_approval and test_settlement_works_with_no_advisory_report_at_all — the advisory module is never on the critical path.",
        refs: [
          { label: "Public AI boundary proof", href: "/evidence/ai-boundary" },
          { label: "ai_cannot_release.rs", href: file("contracts/settlement/src/test/ai_cannot_release.rs") },
        ],
      },
      {
        requirement:
          "Three sample reports covering a complete delivery, a partial delivery, and insufficient evidence, with evidence fixtures and report hashes.",
        status: "done",
        detail:
          "01-complete-delivery scores 94, 02-partial-delivery scores 58, 03-insufficient-evidence scores 8. They are assembled from fixed drafts rather than a live model call, so `pnpm --filter @sprintos/advisory fixtures` regenerates them byte for byte and the hashes below can be checked independently.",
        refs: [{ label: "fixtures", href: `${REPO}/tree/main/packages/advisory/fixtures` }],
      },
      {
        requirement:
          "The same guarantee, demonstrated live on testnet rather than only in a test.",
        status: "done",
        detail:
          "Engagement #1002 milestone 1 was scored 100 out of 100 by the live module, recommendation ReadyForReview, both criteria met at high confidence, nothing listed as missing. The milestone did not move. It stayed at EvidenceSubmitted, the escrow did not change and the builder was not paid. An automated agent holding a funded Stellar account then called approve and release on that milestone and was refused both times with Unauthorized — it is not a reviewer, and the score it was acting on was never an argument either call could accept. The reviewer then signed approve, and signed release separately, and 60 USDC moved. Same milestone, same evidence, same perfect score: the signature is what changed. The module is not a rubber stamp either — on engagement #1001 it scored the same builder 60 and then 75, asking for more both times.",
        refs: [
          { label: "Engagement #1002", href: `${APP_URL || "https://sprintos-ai.vercel.app"}/e/1002` },
          {
            label: "the 100/100 report",
            href: `${APP_URL || "https://sprintos-ai.vercel.app"}/api/advisory?engagement_id=1002&milestone_idx=1&evidence_hash=1285fa7d09a8e1566cdd1a419d468bb5aa2f48202cbc131db7cc137e00c0b5aa`,
          },
          { label: "human approve · fb8c4213", href: "https://stellar.expert/explorer/testnet/tx/fb8c42130023ad7ce64423da6eebfedc60fce63e771f2a04d2bdce2fafbda075" },
          { label: "human release · 823f0d43", href: "https://stellar.expert/explorer/testnet/tx/823f0d43a3f2a0a462e2a35b7788185111dd4f0eb382816f523f4230e49320a7" },
          { label: "revision loop on #1001", href: `${APP_URL || "https://sprintos-ai.vercel.app"}/e/1001` },
        ],
      },
      {
        requirement: "Screenshots of the module in use.",
        status: "done",
        detail:
          "The reviewer desk for engagement #1002 milestone 1, captured with the report generated: acceptance criteria and submitted evidence each marked as matching the chain, the advisory panel reading 100 / 100 and Ready for Review under an ADVISORY · NON-BINDING heading, and directly beneath it the decision panel headed HUMAN DECISION · BINDING offering nothing but Connect wallet. A perfect score and no way to act on it, in one frame.",
        refs: [{ label: "The desk this was captured from", href: `${APP_URL || "https://sprintos-ai.vercel.app"}/review/1002/1` }],
      },
    ],
  },
  {
    id: "d3",
    title: "Deliverable 3 — Public web MVP",
    budget: "1,200 USD",
    asked:
      "Public testnet website, sample engagement pages, role screenshots, wallet signing recording, transaction links, documentation, and demo video.",
    items: [
      {
        requirement:
          "Project admin view: wallet connection, engagement creation, milestone definition, testnet USDC funding, and balance tracking.",
        status: "done",
        detail:
          "A four-step setup that locks each step until the previous one is complete: repository, milestone plan, roles, then review and fund. Nothing is signed until a final screen that states the milestones can never be edited afterwards.",
        refs: [{ label: "/projects/new", href: "/projects/new" }],
      },
      {
        requirement:
          "Builder view: assigned milestones and structured evidence submission.",
        status: "done",
        detail:
          "Each milestone shows its acceptance criteria in full, alongside a typed evidence form. The bundle is hashed and its hash is what the builder signs on chain.",
        refs: [{ label: "/builder", href: "/builder" }],
      },
      {
        requirement:
          "Reviewer view: original criteria, submitted evidence, and the advisory report side by side, then manual Approve and Hold.",
        status: "done",
        detail:
          "Both documents are re-hashed on the server and the decision buttons stay disabled unless both match the ledger. The reviewer must also tick an attestation that they read the evidence themselves. No score ever enables a button.",
        refs: [{ label: "/review", href: "/review" }],
      },
      {
        requirement:
          "For release or refund, the application prepares the transaction and the authorized user reviews and signs it through the connected wallet.",
        status: "done",
        detail:
          "Every write is simulated, prepared, and handed to the wallet. The application holds no key and there is no server-side signing path.",
        refs: [
          { label: "wallet.ts — the only place a signature is requested", href: file("apps/web/lib/stellar/wallet.ts") },
          { label: "contract.ts — simulate, prepare, hand to the wallet", href: file("apps/web/lib/stellar/contract.ts") },
        ],
      },
      {
        requirement:
          "The interface displays milestone status, amounts, deadlines, transaction hashes, and Stellar explorer links.",
        status: "done",
        detail:
          "The public engagement page shows all of them, including a settlement log listing every transaction in order with its signer and its explorer link. The contract records what a milestone's state is but not which transaction produced it, so the application keeps that index — and never trusts it: the server re-reads each transaction from the network and decodes the action, the signer and the milestone from the envelope before storing anything.",
        refs: [{ label: "public engagement page", href: "/e/0" }],
      },
      {
        requirement:
          "A public demo including one completed approval and release scenario and one Hold or refund scenario.",
        status: "done",
        detail:
          "The public testnet records are live: engagement #2 ends in Released after human approval, and engagement #3 ends in Refunded after Hold and the deadline. Each page shows the ledger state, evidence pointers and indexed transaction trail.",
        refs: [
          { label: "Approval → release demo", href: `${APP_URL || "https://sprintos-ai.vercel.app"}/e/2` },
          { label: "Hold → refund demo", href: `${APP_URL || "https://sprintos-ai.vercel.app"}/e/3` },
        ],
      },
      {
        requirement:
          "Documentation: setup guide, usage guide, security notes, reviewer checklist.",
        status: "partial",
        detail:
          "The public docs page now brings setup, workflow, trust model, evidence integrity and API reference together. Architecture, security model, setup and this evidence pack are also written in the repository. A demo video and role screenshots are still outstanding.",
        refs: [
          { label: "Public docs", href: "/docs" },
          { label: "Setup and usage", href: file("docs/SETUP.md") },
          { label: "Architecture", href: file("docs/ARCHITECTURE.md") },
          { label: "Security model", href: file("docs/SECURITY.md") },
        ],
      },
      {
        requirement: "Role screenshots, wallet signing recording, and demo video.",
        status: "partial",
        detail:
          "The role screenshots are captured — sponsor, builder and reviewer views, the projects board, both public engagement records, the reviewer desk holding a 100/100 report, the evidence pack and the AI boundary proof — and they ship with the submission packet. What is left is one recording covering the full path in a wallet: sponsor funds, builder submits, reviewer reads the advisory report and signs approve and release as two separate signatures. That single recording satisfies the demo video and the signing recording together, and it is the only item in this pack that a person still has to sit down and produce.",
        refs: [
          { label: "Sponsor view", href: "/sponsor" },
          { label: "Builder view", href: "/builder" },
          { label: "Reviewer desk with a perfect score", href: `${APP_URL || "https://sprintos-ai.vercel.app"}/review/1002/1` },
        ],
      },
    ],
  },
];

/** The three sample reports, with the hashes anyone can regenerate. */
export const SAMPLE_REPORTS = [
  { name: "01-complete-delivery", score: 94, hash: "sha256:b2c2aa34b7ebc08630aee808e66aa68a924feba07f6815e985b83a0dd34484fe" },
  { name: "02-partial-delivery", score: 58, hash: "sha256:a450fb41923d9d8e5b6c289facc137ecc8eaf63e7321e2beaf9f958d741e64b1" },
  { name: "03-insufficient-evidence", score: 8, hash: "sha256:e3456346679a9ee970a767bbeaac4530951806a51ef75b527d2ce0bf09fa1604" },
] as const;

/** What an Ambassador can run to check the claims above without trusting them. */
export const VERIFY_COMMANDS = [
  { what: "Every contract test, including the AI-cannot-release test", cmd: "cargo test --package sprintos-settlement" },
  { what: "The advisory module cannot reach the chain", cmd: "pnpm lint:boundaries" },
  { what: "Application and schema tests", cmd: "pnpm test" },
  { what: "Regenerate the three sample reports and compare hashes", cmd: "pnpm --filter @sprintos/advisory fixtures" },
] as const;

export function countByStatus(status: EvidenceStatus): number {
  return SECTIONS.reduce(
    (total, section) => total + section.items.filter((item) => item.status === status).length,
    0,
  );
}

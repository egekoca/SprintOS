/** Offline only. Price assumptions and the sample size behind them are in docs/STELHACKS-PILOT.md. */
import { readFileSync } from "node:fs";
import { AdvisoryReport } from "../packages/schemas/src/report.ts";
import { verifyReportHash } from "../packages/advisory/src/generate.ts";
import { costOf } from "./review-prices.mts";

const price = (model: string, input: number, output: number) => costOf(model, { inputTokens: input, outputTokens: output });

const [count, second, pilot] = process.argv.slice(2);
const projects = Number(count ?? 300);
const deep = Number(second ?? Math.ceil(projects / 10));
if (!Number.isSafeInteger(projects) || !Number.isSafeInteger(deep) || projects < 1 || deep < 0 || deep > projects) {
  throw new Error("Usage: pnpm review:pilot [submissions] [deep rechecks] [pilot.jsonl]");
}
// Tokens per project at the 80,000 character limit. Luna measured, Sol's input assumed equal to it.
const luna = price("gpt-5.6-luna", 27_000, 1_071);
const sol = price("gpt-5.6-sol", 27_000, 1_337);
const rows = [
  ["Sol reads everything", 0, sol * projects, 7 * projects],
  ["Luna reads the pool, Sol the finalists", luna * projects, sol * deep, 7 * (projects + deep)],
  ["Same, and 20 projects near the cut read twice more", luna * (projects + 40), sol * deep, 7 * (projects + 40 + deep)],
] as const;
console.log(`Planning for ${projects} projects, ${deep} rechecks. Estimated USD, one repo each, a GitHub token set, no retries or cache discounts.`);
console.table(rows.map(([plan, first, last, github]) => ({
  plan, modelUSD: (first + last).toFixed(2), githubCalls: github,
})));

if (pilot) {
  const groups = new Map<string, {
    reports: number; criteria: number; unknown: number; labels: number; error: number; highMiss: number; cost: number;
  }>();
  const seen = new Set<string>();
  for (const line of readFileSync(pilot, "utf8").split(/\r?\n/).filter((s) => s.trim())) {
    const { report: raw, evaluation, usage, judges } = JSON.parse(line);
    const parsed = AdvisoryReport.safeParse(raw);
    if (!parsed.success || !verifyReportHash(parsed.data) || seen.has(parsed.data.report_id)) {
      throw new Error("Invalid, modified or duplicate pilot report.");
    }
    const report = parsed.data;
    seen.add(report.report_id);
    const mode = evaluation?.source_mode;
    if (!["none", "sample", "deep"].includes(mode)) throw new Error("Missing source mode.");
    const key = `${report.model} / ${mode}`;
    const group = groups.get(key) ?? { reports: 0, criteria: 0, unknown: 0, labels: 0, error: 0, highMiss: 0, cost: 0 };
    group.reports++;
    group.cost += price(report.model, usage?.inputTokens, usage?.outputTokens);
    for (const item of report.criteria) {
      group.criteria++;
      if (item.verdict === "cannot_verify") {
        group.unknown++;
        continue;
      }
      if (!judges || !Object.hasOwn(judges, item.id)) continue;
      const expected = judges[item.id];
      if (!Number.isFinite(expected) || expected < 0 || expected > 100 || item.score === undefined) {
        throw new Error("Judge labels and model scores must be numbers in [0, 100].");
      }
      group.labels++;
      group.error += Math.abs(item.score - expected);
      if (item.score >= 80 && expected < 50) group.highMiss++;
    }
    groups.set(key, group);
  }
  console.table([...groups].map(([stage, group]) => ({
    stage, reports: group.reports, matchedLabels: group.labels,
    unknownPct: (100 * group.unknown / group.criteria).toFixed(1),
    meanAbsoluteError: group.labels ? (group.error / group.labels).toFixed(2) : "unlabelled",
    highScoreDisagreements: group.highMiss,
    meanUSD: (group.cost / group.reports).toFixed(5),
    projectedStageUSD: (group.cost * (stage.endsWith("/ deep") ? deep : projects) / group.reports).toFixed(2),
  })));
}

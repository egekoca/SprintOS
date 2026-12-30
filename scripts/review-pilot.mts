/** Offline only. Price assumptions and the sample size behind them are in docs/STELHACKS-PILOT.md. */
import { readFileSync } from "node:fs";
import { AdvisoryReport } from "../packages/schemas/src/report.ts";
import { verifyReportHash } from "../packages/advisory/src/generate.ts";

const rates = new Map([
  ["gpt-5.4-mini", [0.75, 4.50]],
  ["gpt-5.6", [5, 30]],
  ["gpt-5.6-sol", [5, 30]],
]);

function price(model: string, input: number, output: number) {
  const rate = rates.get(model);
  if (!rate || !Number.isSafeInteger(input) || !Number.isSafeInteger(output) || input < 0 || output < 0) {
    throw new Error("Unknown model rate or invalid usage. Update the local rates before running.");
  }
  return (input * rate[0] + output * rate[1]) / 1_000_000;
}

const [count, second, pilot] = process.argv.slice(2);
const projects = Number(count ?? 300);
const deep = Number(second ?? Math.ceil(projects / 10));
if (!Number.isSafeInteger(projects) || !Number.isSafeInteger(deep) || projects < 1 || deep < 0 || deep > projects) {
  throw new Error("Usage: pnpm review:pilot [submissions] [deep rechecks] [pilot.jsonl]");
}
const full = price("gpt-5.6", 19_794, 955);
const rows = [
  ["All deep", 0, full * projects, projects * 43],
  ["Standard + deep, both 5.6", price("gpt-5.6", 1970, 975) * projects, full * deep, 2 * projects + 43 * deep],
  ["Mini metadata + deep", price("gpt-5.4-mini", 1970, 975) * projects, full * deep, 2 * projects + 43 * deep],
  ["Mini sample + deep (assumption)", price("gpt-5.4-mini", 5000, 1200) * projects, full * deep, 7 * projects + 43 * deep],
] as const;
console.log(`Planning for ${projects} projects, ${deep} rechecks. Estimated USD, one repo each, no retries or cache discounts.`);
console.table(rows.map(([plan, first, last, github]) => ({
  plan, modelUSD: (first + last).toFixed(2), maxGitHubCalls: github,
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

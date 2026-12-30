/** USD per million tokens, standard tier, from developers.openai.com on 2026-12-30. Check before each event. */
const RATES: Record<string, { input: number; cached: number; output: number }> = {
  "gpt-5.6-luna": { input: 0.2, cached: 0.02, output: 1.2 },
  "gpt-5.6-terra": { input: 2, cached: 0.2, output: 12 },
  "gpt-5.6-sol": { input: 5, cached: 0.5, output: 30 },
  "gpt-5.6": { input: 5, cached: 0.5, output: 30 },
  "gpt-5.4-mini": { input: 0.75, cached: 0.075, output: 4.5 },
};

export function costOf(model: string, usage: { inputTokens: number; cachedInputTokens?: number; outputTokens: number }): number {
  const rate = RATES[model];
  const cached = usage.cachedInputTokens ?? 0;
  if (!rate || ![usage.inputTokens, usage.outputTokens, cached].every((n) => Number.isSafeInteger(n) && n >= 0)) {
    throw new Error("Unknown model rate or invalid usage. Update scripts/review-prices.mts before running.");
  }
  return ((usage.inputTokens - cached) * rate.input + cached * rate.cached + usage.outputTokens * rate.output) / 1_000_000;
}

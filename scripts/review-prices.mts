/** USD per million tokens, standard tier, from developers.openai.com on 2026-12-31. Check before each event. */
const RATES: Record<string, { input: number; cached: number; output: number }> = {
  "gpt-6-luna": { input: 0.1, cached: 0.01, output: 0.5 },
  "gpt-6.1-terra": { input: 1, cached: 0.05, output: 5 },
  "gpt-6.2-sol": { input: 2, cached: 0.1, output: 10 },
  "gpt-6.3-astra": { input: 8, cached: 0.4, output: 40 },
  "gpt-5.6-luna": { input: 0.2, cached: 0.02, output: 1.2 },
  "gpt-5.6-terra": { input: 2, cached: 0.2, output: 12 },
  "gpt-5.6-sol": { input: 5, cached: 0.5, output: 30 },
  "gpt-5.6": { input: 5, cached: 0.5, output: 30 },
};

/** Storing a prompt for reuse costs this much more than sending it once. */
const WRITE = 1.25;

export function costOf(
  model: string, usage: { inputTokens: number; cachedInputTokens?: number; cacheWriteTokens?: number; outputTokens: number },
): number {
  const rate = RATES[model];
  const cached = usage.cachedInputTokens ?? 0;
  const written = usage.cacheWriteTokens ?? 0;
  if (!rate || ![usage.inputTokens, usage.outputTokens, cached, written].every((n) => Number.isSafeInteger(n) && n >= 0)) {
    throw new Error("Unknown model rate or invalid usage. Update scripts/review-prices.mts before running.");
  }
  const plain = usage.inputTokens - cached - written;
  return (plain * rate.input + written * rate.input * WRITE + cached * rate.cached + usage.outputTokens * rate.output) / 1_000_000;
}

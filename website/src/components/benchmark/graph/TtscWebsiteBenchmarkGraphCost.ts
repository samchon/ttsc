import type { ITtscWebsiteBenchmarkGraph } from "../../../structures/ITtscWebsiteBenchmarkGraph";

/**
 * Estimates the USD cost of one run from its tokens and the model's list price.
 *
 * It serves harnesses that report usage but no cost, such as Codex. `tokens` is
 * all input plus all output. `cached` is a part of the input and `reasoning` a
 * part of the output, so both leave the remainder before it gets the input
 * price (#3691). The sample does not tell how much of the remainder is visible
 * output, so that part is a slight underestimate. Input dominates agent runs.
 */
function estimate(
  sample: Pick<
    ITtscWebsiteBenchmarkGraph.AgentSample,
    "cached" | "reasoning" | "tokens"
  >,
  rates: ITtscWebsiteBenchmarkGraph.PriceRates,
): number {
  const cached = sample.cached ?? 0;
  const reasoning = sample.reasoning ?? 0;
  return (
    (Math.max(0, sample.tokens - cached - reasoning) * rates.input +
      cached * rates.cachedInput +
      reasoning * rates.output) /
    1_000_000
  );
}

const TtscWebsiteBenchmarkGraphCost = { estimate };

export default TtscWebsiteBenchmarkGraphCost;

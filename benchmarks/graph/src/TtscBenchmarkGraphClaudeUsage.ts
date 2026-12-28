import type { ITtscBenchmarkGraphClaudeUsage } from "./structures/ITtscBenchmarkGraphClaudeUsage.ts";

/**
 * Adds up the tokens of one Claude Code stream.
 *
 * Claude Code writes one `assistant` event per content block. The events of one
 * response share its id and repeat its usage, so each response counts once. The
 * output count of those events is a placeholder from the start of the response.
 * The `result` event holds the real one (#3669).
 *
 * @see https://code.claude.com/docs/en/agent-sdk/cost-tracking
 */
export class TtscBenchmarkGraphClaudeUsage {
  private readonly responses: Map<string, ITtscBenchmarkGraphClaudeUsage> =
    new Map();
  private output: number = 0;

  /**
   * Records the usage of one `assistant` event.
   *
   * @param id Id of the response, or `undefined` in a stream that names none.
   * @param usage Usage that the event repeats.
   */
  public addResponse(
    id: string | undefined,
    usage: ITtscBenchmarkGraphClaudeUsage,
  ): void {
    // Without an id nothing says that two events belong together.
    this.responses.set(id ?? `#${this.responses.size}`, usage);
  }

  /** Records the usage of one `result` event. */
  public addResult(usage: ITtscBenchmarkGraphClaudeUsage): void {
    this.output += usage.output_tokens ?? 0;
  }

  /** Input, cache and output tokens of the stream so far. */
  public get tokens(): number {
    let input: number = 0;
    let placeholder: number = 0;
    for (const usage of this.responses.values()) {
      input +=
        (usage.input_tokens ?? 0) +
        (usage.cache_read_input_tokens ?? 0) +
        (usage.cache_creation_input_tokens ?? 0);
      placeholder += usage.output_tokens ?? 0;
    }
    // A stream that was cut off has no result, only the placeholders.
    return input + Math.max(this.output, placeholder);
  }
}

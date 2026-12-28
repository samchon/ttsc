/** Token counts that a Claude Code stream reports, in tokens. */
export interface ITtscBenchmarkGraphClaudeUsage {
  /** Input written to the prompt cache. Zero when absent. */
  cache_creation_input_tokens?: number;

  /** Input read from the prompt cache. Zero when absent. */
  cache_read_input_tokens?: number;

  /** Input that no cache served. Zero when absent. */
  input_tokens?: number;

  /** Generated tokens. Zero when absent. */
  output_tokens?: number;
}

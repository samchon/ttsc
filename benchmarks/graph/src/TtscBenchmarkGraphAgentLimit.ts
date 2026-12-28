import { TtscBenchmarkNumber } from "./TtscBenchmarkNumber.ts";

/** Time that one sample of a graph benchmark agent may take. */
export namespace TtscBenchmarkGraphAgentLimit {
  /** Limit without an option or a variable, in milliseconds. */
  export const DEFAULT_MS = 900_000;

  /**
   * Reads the limit of an agent.
   *
   * The option `--<agent>-run-timeout-ms` wins over the variable
   * `TTSC_<AGENT>_RUN_TIMEOUT_MS`, and an empty variable counts as unset. Every
   * agent has the same default, because their samples stand side by side
   * (#3909).
   *
   * @param agent Agent that the harness runs.
   * @param options Parsed options of the harness by their names.
   * @param environment Variables of the harness.
   * @returns Milliseconds, or zero for no limit.
   */
  export function read(
    agent: "claude" | "codex",
    options: Readonly<Record<string, string | undefined>>,
    environment: NodeJS.ProcessEnv = process.env,
  ): number {
    const name: string = `${agent}-run-timeout-ms`;
    const variable: string | undefined =
      environment[`TTSC_${agent.toUpperCase()}_RUN_TIMEOUT_MS`];
    return TtscBenchmarkNumber.parseNonNegative(
      options[name] ?? (variable || String(DEFAULT_MS)),
      `--${name}`,
    );
  }
}

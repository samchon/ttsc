import path from "node:path";

import type { ITtscBenchmarkPerformanceArguments } from "./structures/ITtscBenchmarkPerformanceArguments.ts";

/** Command-line and environment parsing for the performance benchmark. */
export namespace TtscBenchmarkPerformanceOption {
  const FLAGS: ReadonlySet<string> = new Set([
    "--allow-missing",
    "--force-install",
    "--format-only",
    "--lint-only",
    "--list",
    "--no-install",
    "--no-pack",
    "--no-setup",
    "--no-website",
    "--only-ttsc-build",
    "--pack-only",
    "--reset",
    "--sequential",
    "--setup-only",
    "--ttsc-build-only",
    "--verbose",
    "--verify-only",
  ]);

  /**
   * Parses project selectors, cell filters, boolean flags, and positionals.
   *
   * An unknown option is an error. A mistyped `--verify-only` would otherwise
   * start the whole benchmark (#3670).
   */
  export function parse(
    arguments_: readonly string[],
  ): ITtscBenchmarkPerformanceArguments {
    const cellFilters: RegExp[] = [];
    const flags: Set<string> = new Set<string>();
    const projectArgs: string[] = [];
    const positional: string[] = [];
    for (let index: number = 0; index < arguments_.length; ++index) {
      const argument: string | undefined = arguments_[index];
      if (argument === undefined) continue;
      if (argument === "--project") {
        const value: string | undefined = arguments_[++index];
        if (value === undefined || value.startsWith("--"))
          throw new Error("--project requires a project name");
        projectArgs.push(...splitProjectList(value));
      } else if (argument.startsWith("--project=")) {
        const value: string = argument.slice("--project=".length);
        if (value.length === 0)
          throw new Error("--project requires a project name");
        projectArgs.push(...splitProjectList(value));
      } else if (argument === "--cell-filter") {
        const value: string | undefined = arguments_[++index];
        if (value === undefined || value.startsWith("--"))
          throw new Error("--cell-filter requires a regular expression");
        cellFilters.push(new RegExp(value));
      } else if (argument.startsWith("--cell-filter=")) {
        const value: string = argument.slice("--cell-filter=".length);
        if (value.length === 0)
          throw new Error("--cell-filter requires a regular expression");
        cellFilters.push(new RegExp(value));
      } else if (FLAGS.has(argument)) flags.add(argument);
      else if (argument.startsWith("-") === false) positional.push(argument);
      // pnpm forwards the separator of `pnpm run start -- --list`.
      else if (argument !== "--")
        throw new Error(
          `unknown option ${argument}; choose --project, --cell-filter, ${[...FLAGS].join(", ")}`,
        );
    }
    return { cellFilters, flags, positional, projectArgs };
  }

  /** Reads a positive, or explicitly zero-allowed, integer environment value. */
  export function number(
    name: string,
    fallback: number,
    options: { allowZero?: boolean } = {},
  ): number {
    const raw: string | undefined = process.env[name];
    if (raw === undefined) return fallback;
    const value: number = Number(raw);
    const minimum: number = options.allowZero === true ? 0 : 1;
    if (Number.isInteger(value) === false || value < minimum)
      throw new Error(
        options.allowZero === true
          ? `${name} must be zero or positive`
          : `${name} must be positive`,
      );
    return value;
  }

  /**
   * Reads a file or folder from the environment as an absolute path.
   *
   * The benchmark uses it from several working directories, so a relative value
   * resolves here, once (#3699). An empty value counts as unset.
   *
   * @param name Environment variable.
   * @param fallback Path without the variable.
   * @param environment Variables of this command.
   */
  export function location(
    name: string,
    fallback: string,
    environment: NodeJS.ProcessEnv = process.env,
  ): string {
    return path.resolve(environment[name] || fallback);
  }

  /** Names the JSON report beside a Markdown report of any name (#3699). */
  export function reportJson(outputMarkdown: string): string {
    return `${outputMarkdown.replace(/\.md$/i, "")}.json`;
  }

  function splitProjectList(value: string): string[] {
    return value
      .split(",")
      .map((entry: string): string => entry.trim())
      .filter((entry: string): boolean => entry.length !== 0);
  }
}

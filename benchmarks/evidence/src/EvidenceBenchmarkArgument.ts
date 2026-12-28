/**
 * Reads the arguments of the commands that take paths and run ids.
 *
 * A path never begins with a dash here. A mistyped option would otherwise
 * become the directory that a report is published into (#3670).
 */
export namespace EvidenceBenchmarkArgument {
  /** Selection of a report or an audit. */
  export interface ISelection {
    /** Run ids of an explicit cohort, empty for the latest runs. */
    runIds: string[];

    /** Positional paths, as typed. */
    paths: string[];
  }

  /**
   * Reads repeated `--run-id <run-id>` options and positional paths.
   *
   * @param command Name of the command, for the error message.
   * @param arguments_ Arguments after the script name.
   * @param limit Number of paths that the command takes.
   */
  export function selection(
    command: string,
    arguments_: readonly string[],
    limit: number,
  ): ISelection {
    const runIds: string[] = [];
    const rest: string[] = [];
    for (let i: number = 0; i < arguments_.length; ++i)
      if (arguments_[i] !== "--run-id") rest.push(arguments_[i]!);
      else {
        const runId: string | undefined = arguments_[++i];
        if (runId === undefined || runId.startsWith("-"))
          throw new Error("Missing value after --run-id.");
        runIds.push(runId);
      }
    return { runIds, paths: paths(command, rest, limit) };
  }

  /**
   * Reads positional paths and refuses any option.
   *
   * @param command Name of the command, for the error message.
   * @param arguments_ Arguments after the script name.
   * @param limit Number of paths that the command takes.
   */
  export function paths(
    command: string,
    arguments_: readonly string[],
    limit: number,
  ): string[] {
    // pnpm forwards the separator of `pnpm report -- <directory>`.
    const values: string[] = arguments_.filter((value) => value !== "--");
    const unexpected: string | undefined =
      values.find((value) => value.startsWith("-")) ?? values[limit];
    if (unexpected !== undefined)
      throw new Error(
        `Unexpected benchmark ${command} argument: ${unexpected}.`,
      );
    return values;
  }

  /**
   * Reads `<stage>` and `<stage>=<console.log>` entries in objective order.
   *
   * @param entries Arguments that name the stages.
   */
  export function stages(
    entries: readonly string[],
  ): { index: number; name: string; console?: string }[] {
    return paths("reconcile", entries, Infinity).map((entry, index) => {
      const equals: number = entry.indexOf("=");
      return equals === -1
        ? { index, name: entry }
        : {
            index,
            name: entry.slice(0, equals),
            console: entry.slice(equals + 1),
          };
    });
  }
}

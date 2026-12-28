import path from "node:path";

/** Command lines of the programs that the graph benchmark starts by name. */
export namespace TtscBenchmarkGraphToolCommand {
  /** A program and its arguments, as `spawn` takes them. */
  export type Command = [command: string, args: string[]];

  /** Named options of a benchmark command. */
  export type Options = Readonly<Record<string, string | undefined>>;

  /** Variables and platform by which a command line is made. */
  export type Host = Pick<NodeJS.Process, "env" | "platform">;

  /**
   * Answers to the interview of `serena project create`.
   *
   * It asks about each language that it detects, twenty-two in VS Code, and
   * aborts at the end of its input. The fixtures are TypeScript, so every offer
   * is declined.
   */
  export const SERENA_ANSWERS = "n\n".repeat(80);

  /**
   * Makes the command line of a program that `PATH` resolves.
   *
   * On Windows such a program can be a `.cmd` file, which only the command
   * processor starts.
   */
  export function of(
    command: string,
    args: readonly string[],
    host: Host = process,
  ): Command {
    return host.platform === "win32"
      ? ["cmd.exe", ["/d", "/s", "/c", command, ...args]]
      : [command, [...args]];
  }

  /** Makes a command line of `codegraph`. */
  export function codegraph(
    args: readonly string[],
    host: Host = process,
  ): Command {
    return of("codegraph", args, host);
  }

  /** Makes a command line of `codebase-memory-mcp`. */
  export function codebaseMemory(
    options: Options,
    args: readonly string[],
    host: Host = process,
  ): Command {
    return of(codebaseMemoryBinary(options, host), args, host);
  }

  /** Names the `codebase-memory-mcp` that the operator chose. */
  export function codebaseMemoryBinary(
    options: Options,
    host: Host = process,
  ): string {
    return resolve(
      options["codebase-memory-binary"] ??
        options["cbm-binary"] ??
        host.env.CODEBASE_MEMORY_MCP_BINARY ??
        "codebase-memory-mcp",
    );
  }

  /** Makes a command line of Serena, which `uvx` starts from its git source. */
  export function serena(
    options: Options,
    args: readonly string[],
    host: Host = process,
  ): Command {
    return of(
      serenaLauncher(options, host),
      ["--from", serenaSource(options, host), "serena", ...args],
      host,
    );
  }

  /** Names the program that starts Serena. */
  export function serenaLauncher(
    options: Options,
    host: Host = process,
  ): string {
    return options["serena-command"] ?? host.env.SERENA_MCP_COMMAND ?? "uvx";
  }

  /** Names the package source from which Serena is started. */
  export function serenaSource(options: Options, host: Host = process): string {
    return (
      options["serena-source"] ??
      host.env.SERENA_SOURCE ??
      "git+https://github.com/oraios/serena"
    );
  }

  /** Makes an absolute path of a program that a path names, and keeps a name. */
  export function resolve(command: string): string {
    return path.isAbsolute(command) || /[\\/]/.test(command)
      ? path.resolve(command)
      : command;
  }
}

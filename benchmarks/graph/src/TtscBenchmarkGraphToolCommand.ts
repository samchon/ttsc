import path from "node:path";

import { TtscBenchmarkGraphSerenaArgument } from "./TtscBenchmarkGraphSerenaArgument.ts";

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

  /**
   * Makes the command line of Serena's MCP server.
   *
   * It is the Serena that built the index, unless the operator wrote the whole
   * argument list.
   *
   * @param context Name of the agent in Serena, which fits its tools to it.
   * @param directory Absolute path of the measured checkout.
   */
  export function serenaServer(
    options: Options,
    context: string,
    directory: string,
    host: Host = process,
  ): Command {
    const written: string | undefined =
      options["serena-args"] ?? host.env.SERENA_MCP_ARGS;
    return [
      serenaLauncher(options, host),
      written
        ? TtscBenchmarkGraphSerenaArgument.parse(written, directory)
        : [
            "--from",
            serenaSource(options, host),
            "serena",
            "start-mcp-server",
            "--context",
            context,
            "--project",
            directory,
            "--enable-web-dashboard",
            "False",
            "--open-web-dashboard",
            "False",
            "--log-level",
            "WARNING",
          ],
    ];
  }

  /** Names the program that starts Serena. */
  export function serenaLauncher(
    options: Options,
    host: Host = process,
  ): string {
    return resolve(
      options["serena-command"] ?? host.env.SERENA_MCP_COMMAND ?? "uvx",
    );
  }

  /** Names the package source from which Serena is started. */
  export function serenaSource(options: Options, host: Host = process): string {
    return (
      options["serena-source"] ??
      host.env.SERENA_SOURCE ??
      "git+https://github.com/oraios/serena"
    );
  }

  /**
   * Makes an absolute path of a program that a path names, and keeps a name.
   *
   * The steps of one cell run in several directories, and the operator wrote the
   * path for one of them.
   */
  function resolve(command: string): string {
    return path.isAbsolute(command) || /[\\/]/.test(command)
      ? path.resolve(command)
      : command;
  }
}

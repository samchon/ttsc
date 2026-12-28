import fs from "node:fs";
import path from "node:path";

import { TtscBenchmarkGraphFixture } from "./TtscBenchmarkGraphFixture.ts";
import type { TtscBenchmarkGraphStep } from "./TtscBenchmarkGraphStep.ts";
import { TtscBenchmarkGraphToolCommand } from "./TtscBenchmarkGraphToolCommand.ts";

/** Builds and removes the index that a compared tool keeps of a checkout. */
export namespace TtscBenchmarkGraphToolIndex {
  /** Tool that needs an index before its first question. */
  export type Tool = keyof typeof DIRECTORIES;

  /** One tool on one checkout. */
  export interface IRequest {
    /** Tool that owns the index. */
    tool: Tool;

    /** Name of the project in the output and in the log files. */
    project: string;

    /** Absolute path of the checkout. */
    directory: string;

    /** Directory of the log files and of the cache of `codebase-memory`. */
    outDirectory: string;

    /** Options by which the operator chose the program of the tool. */
    options: TtscBenchmarkGraphToolCommand.Options;

    /** Runs the commands. */
    step: Pick<TtscBenchmarkGraphStep, "run" | "say" | "time">;

    /** Variables and platform; those of this process by default. */
    host?: TtscBenchmarkGraphToolCommand.Host;
  }

  /** Index that stands while the agents ask one tool. */
  export interface IOpened {
    /** Milliseconds of the build, unless an existing index is used. */
    setupMs?: number;

    /** Cache that the server of `codebase-memory` reads. */
    cacheDirectory?: string;

    /** Removes the index, unless it was there before or shall stay. */
    close(): void;
  }

  /**
   * Names the directories of a checkout that a setup must leave alone.
   *
   * Git ignores them, so the setup would remove the index that the run is about
   * to reuse (#3919).
   */
  export function spared(
    tools: readonly string[],
    flags: ReadonlySet<string>,
  ): string[] {
    return (Object.keys(DIRECTORIES) as Tool[])
      .filter(
        (tool) =>
          tools.includes(tool) &&
          (flags.has(OPTIONS[tool].reuse) ||
            (tool === "serena" && flags.has(OPTIONS[tool].keep))),
      )
      .map((tool) => DIRECTORIES[tool]);
  }

  /**
   * Finds the index that the options tell a run to reuse.
   *
   * A run that reuses an index must find one. The agents would otherwise ask a
   * tool without it, and the cell would look like any other.
   *
   * @returns The directory of the index, or `undefined` if the run builds one.
   */
  export function reusable(
    request: IRequest,
    flags: ReadonlySet<string>,
  ): string | undefined {
    const { directory, host = process, tool } = request;
    const index: string =
      tool === "codebase-memory"
        ? path.resolve(host.env.CBM_CACHE_DIR || cacheDirectory(request))
        : path.join(directory, DIRECTORIES[tool]);
    if (flags.has(OPTIONS[tool].reuse)) {
      if (fs.existsSync(index)) return index;
      throw new Error(`${OPTIONS[tool].reuse} finds no index at ${index}`);
    }
    // Serena keys its cache by the content of each file and checks it at every
    // lookup. The one of an unedited checkout is therefore what a new build
    // would make, which takes minutes on VS Code.
    return tool === "serena" &&
      flags.has(OPTIONS[tool].keep) &&
      fs.existsSync(path.join(index, "cache"))
      ? index
      : undefined;
  }

  /**
   * Finds or builds the index for the questions of the agents.
   *
   * A run removes only what it built itself (#3919).
   */
  export function open(request: IRequest, flags: ReadonlySet<string>): IOpened {
    const { project, step, tool } = request;
    const cache = (directory: string) =>
      tool === "codebase-memory" ? { cacheDirectory: directory } : {};
    const reused: string | undefined = reusable(request, flags);
    if (reused !== undefined) {
      ignore(request);
      step.say(`${tool} index ${project}: reused`);
      return { ...cache(reused), close: () => {} };
    }
    try {
      return {
        setupMs: build(request),
        ...cache(cacheDirectory(request)),
        close: () => {
          if (!flags.has(OPTIONS[tool].keep)) remove(request);
        },
      };
    } catch (error) {
      // Part of an index must not wait for a run that reuses it.
      remove(request);
      throw error;
    }
  }

  /**
   * Builds the index anew, and returns the milliseconds of the build alone.
   *
   * Every tool gets the build that its own manual prescribes. Without it, the
   * benchmark would measure what was withheld. Serena first wants a project,
   * which `project create` makes in an interview. That is no work on the index,
   * so it is not timed.
   */
  export function build(request: IRequest): number {
    const { directory, options, project, step, host = process } = request;
    const log = (name: string) =>
      path.join(request.outDirectory, `${name}-${project}`);
    ignore(request);
    remove(request);
    if (request.tool === "codegraph") {
      const { command, args, ...verbatim } =
        TtscBenchmarkGraphToolCommand.codegraph(["init", directory], host);
      return step.time(command, args, {
        ...verbatim,
        label: `codegraph index ${project}`,
        logBase: log("codegraph-index"),
      });
    }
    if (request.tool === "codebase-memory") {
      const cache: string = cacheDirectory(request);
      const mode: string | undefined = host.env.TTSC_BENCH_CBM_MODE;
      fs.mkdirSync(cache, { recursive: true });
      const { command, args, ...verbatim } =
        TtscBenchmarkGraphToolCommand.codebaseMemory(
          options,
          [
            "cli",
            "index_repository",
            // The mode is full by default, moderate or fast. Only the fast one,
            // which leaves semantic similarity out, can index VS Code on a host
            // of 64 GB.
            JSON.stringify({ repo_path: directory, ...(mode ? { mode } : {}) }),
          ],
          host,
        );
      return step.time(command, args, {
        ...verbatim,
        label: `codebase-memory index ${project}`,
        logBase: log("codebase-memory-index"),
        env: {
          CBM_CACHE_DIR: cache,
          CBM_LOG_LEVEL: host.env.CBM_LOG_LEVEL ?? "warn",
        },
      });
    }
    const serena = (args: string[]) =>
      TtscBenchmarkGraphToolCommand.serena(options, args, host);
    const create = serena(["project", "create", directory]);
    const index = serena(["project", "index"]);
    const interview = {
      cwd: directory,
      input: TtscBenchmarkGraphToolCommand.SERENA_ANSWERS,
      windowsVerbatimArguments: index.windowsVerbatimArguments,
    };
    step.run(create.command, create.args, {
      ...interview,
      label: `serena project create ${project}`,
      logBase: log("serena-create"),
    });
    return step.time(index.command, index.args, {
      ...interview,
      label: `serena project index ${project}`,
      logBase: log("serena-index"),
    });
  }

  /** Removes the index, and the cache that this run made for it. */
  export function remove(
    request: Pick<IRequest, "directory" | "outDirectory" | "project" | "tool">,
  ): void {
    const { directory, outDirectory, tool } = request;
    TtscBenchmarkGraphFixture.removeInside(directory, DIRECTORIES[tool]);
    if (tool === "codebase-memory")
      TtscBenchmarkGraphFixture.removeInside(
        outDirectory,
        cacheDirectory(request),
      );
  }

  function ignore({ directory, tool }: IRequest): void {
    TtscBenchmarkGraphFixture.ignore(directory, `${DIRECTORIES[tool]}/`);
  }

  /** Names the cache of `codebase-memory` for one project of this run. */
  function cacheDirectory(
    request: Pick<IRequest, "outDirectory" | "project">,
  ): string {
    return path.join(
      request.outDirectory,
      "codebase-memory-cache",
      request.project,
    );
  }

  /** Directory that each tool writes into a checkout. */
  const DIRECTORIES = {
    codegraph: ".codegraph",
    "codebase-memory": ".codebase-memory",
    serena: ".serena",
  } as const;

  /** Options that reuse the index of a tool, and that keep it after a run. */
  const OPTIONS = {
    codegraph: {
      keep: "--keep-codegraph-index",
      reuse: "--no-codegraph-index",
    },
    "codebase-memory": {
      keep: "--keep-codebase-memory-index",
      reuse: "--no-codebase-memory-index",
    },
    serena: { keep: "--keep-serena-project", reuse: "--no-serena-index" },
  } as const;
}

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
    step: Pick<TtscBenchmarkGraphStep, "run" | "time">;

    /** Variables and platform; those of this process by default. */
    host?: TtscBenchmarkGraphToolCommand.Host;
  }

  /** Directory that each tool writes into a checkout. */
  export const DIRECTORIES = {
    codegraph: ".codegraph",
    "codebase-memory": ".codebase-memory",
    serena: ".serena",
  } as const;

  /** Names the cache of `codebase-memory` for one project of this run. */
  export function cacheDirectory(
    request: Pick<IRequest, "outDirectory" | "project">,
  ): string {
    return path.join(
      request.outDirectory,
      "codebase-memory-cache",
      request.project,
    );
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
    TtscBenchmarkGraphFixture.ignore(
      directory,
      `${DIRECTORIES[request.tool]}/`,
    );
    remove(request);
    if (request.tool === "codegraph")
      return step.time(
        ...TtscBenchmarkGraphToolCommand.codegraph(["init", directory], host),
        {
          label: `codegraph index ${project}`,
          logBase: log("codegraph-index"),
        },
      );
    if (request.tool === "codebase-memory") {
      const cache: string = cacheDirectory(request);
      const mode: string | undefined = host.env.TTSC_BENCH_CBM_MODE;
      fs.mkdirSync(cache, { recursive: true });
      return step.time(
        ...TtscBenchmarkGraphToolCommand.codebaseMemory(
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
        ),
        {
          label: `codebase-memory index ${project}`,
          logBase: log("codebase-memory-index"),
          env: {
            CBM_CACHE_DIR: cache,
            CBM_LOG_LEVEL: host.env.CBM_LOG_LEVEL ?? "warn",
          },
        },
      );
    }
    const serena = (args: string[]) =>
      TtscBenchmarkGraphToolCommand.serena(options, args, host);
    const interview = {
      cwd: directory,
      input: TtscBenchmarkGraphToolCommand.SERENA_ANSWERS,
    };
    step.run(...serena(["project", "create", directory]), {
      ...interview,
      label: `serena project create ${project}`,
      logBase: log("serena-create"),
    });
    return step.time(...serena(["project", "index"]), {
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
}

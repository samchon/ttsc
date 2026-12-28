import path from "node:path";

import type { ResidentCheckWatchChange } from "../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchChange";
import type { RunBuildOptions } from "../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import type { WatchTopologyWorkerProtocol } from "../../../../packages/ttsc/src/launcher/internal/watch/WatchTopologyWorkerProtocol";
import { WorkspaceProjectWatch } from "../../../../packages/ttsc/src/launcher/internal/watch/WorkspaceProjectWatch";
import type { TtscBuildResult } from "../../../../packages/ttsc/src/structures/internal/TtscBuildResult";

/** Whether the projects are checked by a session, or once per question. */
export type WorkspaceProjectLane = "one-shot" | "resident";

/** What one check of a project reports. */
export interface WorkspaceProjectReport extends Partial<TtscBuildResult> {
  /** Whether the whole watch is ended from inside this check. */
  closes?: boolean;
  delegates?: string[];
  /**
   * What decided its plugin descriptors, in a load that began at 5; none when
   * it ended before that.
   */
  descriptors?: string[];
  /** Files its project rules read; none when it failed before it knew them. */
  inputs?: string[];
  plugins?: string[];
  laterRoots?: string[];
  pluginWorkspace?: Parameters<
    NonNullable<RunBuildOptions["onWatchInputs"]>
  >[2];
  repaired?: string[];
  throws?: boolean;
  /** Paths its workspace ownership consulted, by the lane that did. */
  workspace?: string[][];
}

/** One watch of {@link openWorkspaceProjects}. */
export type WorkspaceProjects = ReturnType<typeof openWorkspaceProjects>;

/**
 * Open the real watch of delegated projects over parts that the test authors.
 *
 * The checks, sessions, watches and the owner write into one transcript, so a
 * dropped call, a dropped argument, a changed order and an extra check all
 * differ from the lines that the test writes. No process, thread or watcher
 * starts.
 *
 * @param root The directory that holds one directory per project.
 * @param reports What the checks of each project report, in order. A check
 *   without an entry finds nothing.
 * @param refused Transcript lines whose call fails once with "refused".
 */
export function openWorkspaceProjects(
  root: string,
  lane: WorkspaceProjectLane,
  reports: Record<string, WorkspaceProjectReport[]> = {},
  options: ConstructorParameters<typeof WorkspaceProjectWatch>[0] = {},
  refused: string[] = [],
) {
  const log: string[] = [];
  const refusals = new Set(refused);
  const refuse = (name: string): void => {
    if (refusals.delete(name)) throw new Error("refused");
  };
  const pauses = new Map<string, () => Promise<void>>();
  /** The wait of a call that the test keeps under way, if it does. */
  const paused = (name: string): Promise<void> | undefined => {
    const wait = pauses.get(name);
    pauses.delete(name);
    return wait?.();
  };
  const config = (name: string) => path.join(root, name, "tsconfig.json");
  const nameOf = (file: string) => path.basename(path.dirname(file));
  const message = (error: unknown) => (error as Error).message;

  // The checks.
  const asked: RunBuildOptions[] = [];
  const begin = (given: RunBuildOptions, change?: ResidentCheckWatchChange) => {
    const name = nameOf(given.tsconfig!);
    asked.push(given);
    log.push(
      `${name} check${change === undefined ? "" : ` ${JSON.stringify(change)}`}`,
    );
    const report = reports[name]?.shift() ?? {};
    if (report.closes === true) void watch.close();
    if (report.throws === true) throw new Error("refused");
    if (report.delegates !== undefined)
      given.checkWorkspaceProjects!(
        given.tsconfig!,
        report.delegates.map(config),
      );
    for (const files of report.workspace ?? [])
      given.onWorkspaceInputs?.(
        Object.fromEntries(files.map((file) => [file, "digest"])),
      );
    return report;
  };
  const publications = (
    given: RunBuildOptions,
    report: WorkspaceProjectReport,
  ) => [
    () =>
      report.descriptors === undefined
        ? undefined
        : given.onDescriptorInputs?.(report.descriptors, 5),
    () =>
      report.plugins === undefined
        ? undefined
        : given.onWatchInputs?.(
            report.plugins,
            undefined,
            report.pluginWorkspace,
            report.repaired,
          ),
    () =>
      report.laterRoots === undefined
        ? undefined
        : given.onWatchInputs?.(report.laterRoots),
    () =>
      report.inputs === undefined
        ? undefined
        : given.onProjectInputs?.({ files: report.inputs, globs: [], root }),
  ];
  const end = ({
    closes: _closes,
    delegates: _delegates,
    descriptors: _descriptors,
    inputs: _inputs,
    plugins: _plugins,
    laterRoots: _laterRoots,
    pluginWorkspace: _pluginWorkspace,
    repaired: _repaired,
    throws: _throws,
    workspace: _workspace,
    ...result
  }: WorkspaceProjectReport): TtscBuildResult => ({
    diagnostics: [],
    programFiles: ["index.ts"],
    status: 0,
    stderr: "",
    stdout: "",
    ...result,
  });
  const check = (given: RunBuildOptions): TtscBuildResult => {
    const report = begin(given);
    for (const publish of publications(given, report)) void publish();
    return end(report);
  };

  // The watches.
  const opened: WatchTopologyWorkerProtocol.Options[] = [];
  const workspaces: unknown[][] = [];
  const hearings = new Map<string, WatchTopologyWorkerProtocol.Callbacks>();
  const held = new Map<string, Promise<void>>();
  /** Whether the comparison of a project's watch reaches every input. */
  const compares = new Map<string, boolean>();
  const createTopology: WorkspaceProjectWatch.Operations["createTopology"] = (
    given,
    callbacks,
  ) => {
    const name = nameOf(given.tsconfig!);
    opened.push(given);
    hearings.set(name, callbacks);
    return {
      beginBuild: () => {
        log.push(`${name} begin`);
        return 7;
      },
      close: () => {
        log.push(`${name} close`);
        refuse(`${name} close`);
        return held.get(name) ?? Promise.resolve();
      },
      endBuild: () => void log.push(`${name} end`),
      followUnresolvedImports: async (diagnostics) => {
        log.push(`${name} follow ${diagnostics.length}`);
        refuse(`${name} follow`);
      },
      membershipRevision: 7,
      refresh: async (...args) => {
        const given = [...args];
        while (given.at(-1) === undefined) given.pop();
        const line = `${name} refresh ${JSON.stringify(given)}`;
        log.push(line);
        refuse(`${name} refresh ${args[0]}`);
        const wait = paused(line);
        if (wait !== undefined) await wait;
      },
      setDescriptorInputs: async (files, since) =>
        void log.push(
          `${name} descriptors since ${since} ${JSON.stringify(files)}`,
        ),
      setExtraInputs: async (inputs, _identities, workspace, repaired) => {
        workspaces.push([workspace, repaired]);
        log.push(`${name} plugins ${JSON.stringify(inputs)}`);
      },
      setProjectInputs: async ({ files }) =>
        void log.push(`${name} inputs ${JSON.stringify(files)}`),
      flushNotifications: async () => {
        const reached = compares.get(name);
        if (reached !== undefined && callbacks.mayMissChanges!())
          callbacks.onCompared!(reached);
      },
      whenIdle: async () => {
        await held.get(name);
        refuse(`${name} idle`);
      },
    };
  };

  const watch: WorkspaceProjectWatch = new WorkspaceProjectWatch(
    options,
    {
      onChange: () => void log.push("change"),
      onError: (location, error) =>
        void log.push(`error ${nameOf(location)}: ${message(error)}`),
      onFailure: (error) => void log.push(`failure ${message(error)}`),
      onProjectInputWatchUnavailable: (roots) =>
        void log.push(`unavailable ${JSON.stringify(roots)}`),
    },
    {
      check,
      checkAsync: async (given) => check(given),
      createTopology,
      ...(lane === "resident"
        ? {
            createSession: () => {
              let name = "";
              return {
                close: async () => {
                  log.push(`${name} leave`);
                  refuse(`${name} leave`);
                },
                judgeRewrite: async (file: string) => {
                  log.push(`${name} judges ${file}`);
                  return "moved" as const;
                },
                membership: async (paths: readonly string[]) => {
                  log.push(`${name} membership ${JSON.stringify(paths)}`);
                  return "moved" as const;
                },
                unresolvedLookups: async () => {
                  log.push(`${name} lookups`);
                  return { files: [], lines: [] };
                },
                run: async (given: RunBuildOptions, change = {}) => {
                  name = nameOf(given.tsconfig!);
                  const report = begin(given, change);
                  const wait = paused(
                    `${name} check ${JSON.stringify(change)}`,
                  );
                  if (wait !== undefined) await wait;
                  for (const publish of publications(given, report))
                    await publish();
                  return end(report);
                },
              };
            },
          }
        : {}),
    },
  );
  return {
    asked,
    compares,
    config,
    /** Run one cycle that reaches these projects. */
    cycle: async (names: string[]): Promise<TtscBuildResult> =>
      lane === "resident"
        ? watch.checksAsync()(config("consumer"), names.map(config))
        : watch.checks()(config("consumer"), names.map(config)),
    /** Announce an edit of a project's one source. */
    edit: (name: string) =>
      hearings.get(name)!.onInputChange({ kind: "compiler", path: "index.ts" }),
    hearing: (name: string) => hearings.get(name)!,
    /** Keep a project's watch delivering until the answer is called. */
    hold: (name: string): (() => void) => {
      let release!: () => void;
      held.set(name, new Promise((resolve) => (release = resolve)));
      return release;
    },
    opened,
    /**
     * Keep one refresh, or one check of a session, under way.
     *
     * @param line The transcript line of the call.
     * @returns When the call began, and what lets it answer or fail.
     */
    pause: (line: string) => {
      const begun = Promise.withResolvers<void>();
      const answer = Promise.withResolvers<void>();
      pauses.set(line, () => {
        begun.resolve();
        return answer.promise;
      });
      return {
        begun: begun.promise,
        resume: (failure?: Error): void =>
          failure === undefined ? answer.resolve() : answer.reject(failure),
      };
    },
    workspaces,
    take: () => log.splice(0),
    watch,
  };
}

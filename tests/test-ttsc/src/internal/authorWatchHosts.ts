import fs from "node:fs";
import path from "node:path";

import type { ResidentCheckProcessOptions } from "../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessOptions";
import type { ResidentCheckProcessPool } from "../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessPool";
import type { ResidentCheckRequest } from "../../../../packages/ttsc/src/compiler/internal/ResidentCheckRequest";
import type { ResidentCheckResult } from "../../../../packages/ttsc/src/compiler/internal/ResidentCheckResult";
import type { BuildEdges } from "../../../../packages/ttsc/src/compiler/internal/build/BuildEdges";
import { ResidentCheckWatchSession } from "../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchSession";
import type { RunBuildOptions } from "../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import type { loadProjectPlugins } from "../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import type { ITtscLoadedNativePlugin } from "../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import type { ITtscProjectInputSnapshot } from "../../../../packages/ttsc/src/structures/internal/ITtscProjectInputSnapshot";
import type { TtscBuildResult } from "../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Create a project whose watch sessions run on hosts, commands and plugins the
 * test authors.
 *
 * Everything a session asks is written to `log` in order: a plugin load, the
 * start, each request and the exit of a host, and each command that runs once.
 * Paths appear by their base names.
 */
export function authorWatchHosts() {
  const base = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-watch-hosts-"),
  );
  const root = path.join(base, "project");
  const at = (...parts: string[]): string => path.join(root, ...parts);
  fs.mkdirSync(at("src"), { recursive: true });
  fs.writeFileSync(
    at("tsconfig.json"),
    JSON.stringify({ compilerOptions: { outDir: "dist" }, include: ["src"] }),
  );
  const [a, b, c] = [at("src", "a.ts"), at("src", "b.ts"), at("src", "c.ts")];
  for (const file of [a, b, c]) fs.writeFileSync(file, "export {};\n");
  // Read by a transform plugin, and absent.
  const schema = at("schema.json");
  // A workspace project whose check a host leaves to the watch.
  const sibling = path.join(base, "sibling", "tsconfig.json");
  const executable = (name: string): string => {
    const file = path.join(base, name);
    fs.writeFileSync(file, "");
    return file;
  };
  const compiler = executable("tsc");
  const plugin = (
    name: string,
    stage: ITtscLoadedNativePlugin["stage"],
    capabilities: ITtscLoadedNativePlugin["capabilities"],
    reportsTypeScriptDiagnostics = false,
  ): ITtscLoadedNativePlugin => ({
    binary: executable(name),
    capabilities,
    config: { transform: name },
    kind: "executable",
    name,
    reportsTypeScriptDiagnostics,
    source: name,
    stage,
  });

  const log: string[] = [];
  const text = (request: ResidentCheckRequest): string =>
    JSON.stringify(request, (_key, value: unknown) =>
      typeof value === "string" ? path.basename(value) : value,
    );

  /** Open one session over these plugins, with an empty log. */
  const open = (
    plugins: ITtscLoadedNativePlugin[],
    pool?: Pick<ResidentCheckProcessPool, "acquire">,
  ) => {
    log.length = 0;
    const replies = new Map<string, Reply[]>();
    const starts: ResidentCheckProcessOptions[] = [];
    const snapshots: (
      | ITtscProjectInputSnapshot
      | { failure: string; stdout: string }
    )[] = [];
    let refusedExit: Error | undefined;
    let refusedHost: string | undefined;
    let setupFailure: Error | undefined;
    let repairs: readonly string[] = [];
    const edges: BuildEdges = {
      node: () => process.execPath,
      plugins: function* ({ onProjectInputs }) {
        log.push("load");
        if (setupFailure !== undefined) {
          if (repairs.length !== 0)
            yield onProjectInputs?.({
              files: repairs,
              globs: [],
              reloadFiles: repairs,
              root,
            });
          throw setupFailure;
        }
        return { nativePlugins: plugins } as unknown as ReturnType<
          typeof loadProjectPlugins
        >;
      },
      resident: (options): ResidentCheckProcessPool.Process => {
        const name = path.basename(options.binary);
        starts.push(options);
        log.push(`${name} starts ${options.args[0]}`);
        const exit = Promise.withResolvers<void>();
        void exit.promise.catch(() => {});
        let ended = false;
        const end = (): void => {
          if (ended) return;
          ended = true;
          // A process ends some time after it was told to.
          setImmediate(() => {
            log.push(`${name} exits`);
            if (refusedExit && (!refusedHost || refusedHost === name))
              exit.reject(refusedExit);
            else exit.resolve();
          });
        };
        return {
          close: () => {
            end();
            return exit.promise;
          },
          dispose: end,
          request: async (request) => {
            log.push(`${name} ${text(request)}`);
            const reply = replies.get(name)?.shift() ?? {};
            if (reply instanceof Error) throw reply;
            return {
              diagnostics: [],
              status: 0,
              stderr: "",
              stdout: "",
              telemetry: {
                pid: 1,
                programLoads: 1,
                programUpdates: 0,
                reused: true,
              },
              ...reply,
            };
          },
          waitForExit: () => exit.promise,
        };
      },
      spawn: (binary, args) => {
        const verb = binary === compiler ? flags(args) : args[0];
        // The compiler's private state, which it writes and later reads again.
        const state = args.find((arg) => arg.endsWith(".tsbuildinfo"));
        const kept = state !== undefined && fs.existsSync(state);
        // A host that can report what it read does so in the file it is given.
        const report = args.find((arg) =>
          arg.startsWith(
            `--${args[0] === "check" ? "check" : "emit"}-observations-json=`,
          ),
        );
        log.push(
          `${path.basename(binary)} runs ${verb}${kept ? " again" : ""}${report === undefined ? "" : " observed"}`,
        );
        if (state !== undefined) fs.writeFileSync(state, "{}");
        if (report !== undefined)
          fs.writeFileSync(
            report.slice(report.indexOf("=") + 1),
            JSON.stringify({
              hostInputHashes: { [schema]: null },
              hostInputRealpaths: {},
              hostInputs: [schema],
              ...(args.includes("--workspace-projects")
                ? { workspaceConfigs: [sibling] }
                : {}),
            }),
          );
        const snapshot =
          args[0] === "project-inputs" ? snapshots.at(-1) : undefined;
        const failed = snapshot && "failure" in snapshot ? snapshot : undefined;
        return {
          output: [],
          pid: 1,
          signal: null,
          status: failed === undefined ? 0 : 2,
          stderr: failed?.failure ?? "",
          stdout:
            args[0] === "project-inputs"
              ? (failed?.stdout ?? JSON.stringify(snapshot))
              : `${path.basename(binary)} one-shot\n`,
        };
      },
    };
    // A session with a pool has every host started there.
    const { resident, ...rest } = edges;
    const session =
      pool === undefined
        ? new ResidentCheckWatchSession(undefined, edges)
        : new ResidentCheckWatchSession(
            { ...pool, start: resident } as ResidentCheckProcessPool,
            rest,
          );
    return {
      /** Author the next replies of one host, by the name of its binary. */
      answer: (name: string, ...next: Reply[]) => replies.set(name, next),
      /** Run one cycle, a check unless the options ask for an emit. */
      cycle: async (
        change: Parameters<ResidentCheckWatchSession["run"]>[1],
        options: RunBuildOptions = {},
      ): Promise<TtscBuildResult> => {
        log.length = 0;
        return session.run(
          {
            binary: compiler,
            cwd: root,
            emit: false,
            plugins: plugins.map(({ config }) => config),
            quiet: true,
            tsconfig: at("tsconfig.json"),
            ...options,
          },
          change,
        );
      },
      /** Fail the plugin load, which names `files` as what repairs it. */
      failSetup: (error: Error | undefined, files: readonly string[] = []) => {
        setupFailure = error;
        repairs = files;
      },
      refuseExit: (error: Error | undefined, host?: string) => {
        refusedExit = error;
        refusedHost = host;
      },
      session,
      /** What `project-inputs` answers; the last one counts. */
      snapshots,
      /** How each host was started. */
      starts,
    };
  };

  return {
    at,
    /** A check host that leaves TypeScript's own errors to the compiler. */
    audit: plugin("audit", "check", { residentCheck: true }),
    /** A transform host that stays for checks and for emits. */
    compile: plugin("compile", "transform", {
      residentBuild: true,
      residentCheck: true,
    }),
    compiler,
    /** A check host that reports TypeScript's errors and the membership. */
    lint: plugin(
      "lint",
      "check",
      { residentCheck: true, residentCheckCandidates: true },
      true,
    ),
    log,
    open,
    plugin,
    /** The reply of a host that reported TypeScript's own errors. */
    reported: { typeScriptDiagnosticsReported: true as const },
    root,
    schema,
    sibling,
    /** The project's three sources. */
    sources: [a, b, c] as const,
  };
}

/** What a host answers one request with, or how its transport fails. */
type Reply = Partial<ResidentCheckResult> | Error;

/** The compiler's flags that tell one kind of run from another. */
function flags(args: readonly string[]): string {
  return [
    args[args.indexOf("--noEmit") + 1] === "false" ? "emit" : "check",
    ...(args.includes("--noCheck") ? ["unchecked"] : []),
    ...(args.includes("--noEmitOnError") ? ["guarded"] : []),
    ...args
      .filter((arg) => arg.endsWith(".tsbuildinfo"))
      .map((arg) => path.basename(arg)),
  ].join(" ");
}

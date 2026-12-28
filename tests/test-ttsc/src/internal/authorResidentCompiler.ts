import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { ResidentCheckProcessOptions } from "../../../../packages/ttsc/src/compiler/internal/ResidentCheckProcessOptions";
import type { ResidentCheckRequest } from "../../../../packages/ttsc/src/compiler/internal/ResidentCheckRequest";
import type { ResidentCheckResult } from "../../../../packages/ttsc/src/compiler/internal/ResidentCheckResult";
import { CompilerInputs } from "../../../../packages/ttsc/src/compiler/internal/build/CompilerInputs";
import type { ResidentCheckWatchChange } from "../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchChange";
import { ResidentCheckWatchSession } from "../../../../packages/ttsc/src/compiler/internal/build/ResidentCheckWatchSession";
import type { RunBuildOptions } from "../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import type { loadProjectPlugins } from "../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import type { ITtscLoadedNativePlugin } from "../../../../packages/ttsc/src/structures/internal/ITtscLoadedNativePlugin";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * A watch session over an installed compiler, whose log names each process it
 * starts, asks and ends, in order.
 *
 * The hosts, the one-shot compiler and the plugin load are supplied. In the log
 * `tsc` is the resident host of the compiler, `lint` a check, `engine` the
 * transform of a workspace package, `compile` a one-shot run and `list` a
 * listing.
 */
export function authorResidentCompiler(
  props: {
    compilerOptions?: Record<string, unknown>;
    /** Settles once a host that has to end did; at once when left out. */
    exit?: () => Promise<void>;
    /** Whether the helper lacks its compile host. */
    host?: "none";
    /** What differs in the manifest of the installed compiler. */
    manifest?: Record<string, unknown>;
    /** Whether the project selects a check. */
    plugins?: "lint";
    /** Hears each request before it is answered. */
    requested?: () => void;
    /** Whether a workspace package `engine` stands beside the project. */
    workspace?: true;
  } = {},
) {
  type Reply = Partial<ResidentCheckResult> | Error;
  const platform = `typescript-${process.platform}-${process.arch}`;
  const windows = process.platform === "win32";
  const executable = windows ? "tsc.exe" : "tsc";
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": "{}",
      "tsconfig.json": JSON.stringify({
        compilerOptions: {
          outDir: "dist",
          rootDir: ".",
          ...props.compilerOptions,
        },
        include: ["src"],
      }),
      "src/index.ts": "export {};",
      "src/helper.ts": "export {};",
      "bin/custom": "",
      "bin/lint": "",
      "bin/engine": "",
      "node_modules/typescript/package.json": JSON.stringify({
        name: "typescript",
        version: "7.1.2",
        gitHead: "0123456789abcdef",
        ...props.manifest,
      }),
      [`node_modules/@typescript/${platform}/package.json`]: "{}",
      [`node_modules/@typescript/${platform}/lib/${executable}`]: "",
      ...(props.workspace === true
        ? {
            "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
            "packages/engine/package.json": "{}",
            "packages/engine/tsconfig.json": "{}",
            "packages/engine/index.ts": "export {};",
          }
        : {}),
    }),
  );
  const at = (...parts: string[]): string => path.join(root, ...parts);
  /** The files of the installed package that hold the compiler. */
  const installation = path.join("node_modules", "@typescript", platform);
  const compiler = at(installation, "lib", executable);
  const helper = at("bin", "ttsc");
  const host = at("bin", windows ? "ttsc-compile.exe" : "ttsc-compile");
  if (props.host !== "none") fs.writeFileSync(host, "");
  const [index, other] = [at("src", "index.ts"), at("src", "helper.ts")];
  const plugin = (
    name: string,
    stage: ITtscLoadedNativePlugin["stage"],
    capabilities: ITtscLoadedNativePlugin["capabilities"],
  ): ITtscLoadedNativePlugin => ({
    binary: at("bin", name),
    capabilities,
    config: { transform: name },
    kind: "linked",
    name,
    reportsTypeScriptDiagnostics: stage === "check",
    source: name,
    stage,
  });
  const own =
    props.plugins === "lint"
      ? [plugin("lint", "check", { residentCheck: true })]
      : [];
  const engine = plugin("engine", "transform", {
    fileTransformProjects: true,
    residentBuild: true,
  });

  const log: string[] = [];
  const replies = new Map<string, Reply[]>();
  const stamped: string[] = [];
  const stamps = new Map<string, string>();
  let still = false;
  const starts: ResidentCheckProcessOptions[] = [];
  let program: readonly string[] = [index, other];
  let state: string | undefined;
  let resumed = false;
  let status = 0;
  const text = (request: ResidentCheckRequest): string =>
    JSON.stringify(request, (_key, value: unknown) =>
      typeof value === "string" ? path.basename(value) : value,
    );
  const session = new ResidentCheckWatchSession(undefined, {
    node: () => process.execPath,
    plugins: function* ({ tsconfig, workspaceOwner }) {
      if (workspaceOwner !== true)
        return { nativePlugins: own } as unknown as ReturnType<
          typeof loadProjectPlugins
        >;
      return {
        descriptorReadsDeclared: true,
        discoveryInputsComplete: true,
        hostInputHashes: {},
        hostInputRealpaths: {},
        hostInputs: [],
        project: { root: path.dirname(tsconfig!) },
        workspace: {
          environment: () => undefined,
          link: () => engine.binary,
          plugins: [engine],
        },
      } as unknown as ReturnType<typeof loadProjectPlugins>;
    },
    resident: (options) => {
      const compiles = options.binary === host;
      const name = compiles ? "tsc" : path.basename(options.binary);
      if (compiles) starts.push(options);
      log.push(`${name} starts`);
      let exit: Promise<void> | undefined;
      const end = (): Promise<void> => {
        if (exit !== undefined) return exit;
        const record = (): void => {
          log.push(`${name} ends`);
        };
        if (props.exit) exit = props.exit().then(record);
        else {
          record();
          exit = Promise.resolve();
        }
        return exit;
      };
      return {
        close: end,
        dispose: end,
        request: async (request) => {
          log.push(`${name} ${text(request)}`);
          props.requested?.();
          const reply = replies.get(name)?.shift() ?? {};
          if (reply instanceof Error) throw reply;
          return {
            diagnostics: [],
            programFiles: [...program],
            status: 0,
            stderr: "",
            stdout: "",
            telemetry: {
              pid: 1,
              programLoads: 1,
              programUpdates: 0,
              reused: true,
            },
            ...(name === "lint"
              ? { typeScriptDiagnosticsReported: true as const }
              : {}),
            ...reply,
          };
        },
        waitForExit: () => {
          assert.ok(exit);
          return exit;
        },
      };
    },
    stamp: (file) => {
      stamped.push(file);
      if (!still) stamps.set(file, CompilerInputs.stamp(file));
      return stamps.get(file)!;
    },
    spawn: (_binary, args) => {
      log.push(args.includes("--listFilesOnly") ? "list" : "compile");
      const position = args.indexOf("--tsBuildInfoFile");
      if (position !== -1) {
        state = args[position + 1]!;
        resumed = fs.existsSync(state);
        fs.writeFileSync(state, "{}");
      }
      return {
        output: [],
        pid: 1,
        signal: null,
        status,
        stderr: "",
        stdout: program.map((file) => `${file}\n`).join(""),
      };
    },
  });
  const run = async (
    change: ResidentCheckWatchChange,
    options: RunBuildOptions = {},
  ) => {
    log.length = stamped.length = 0;
    return session.run(
      {
        binary: compiler,
        cwd: root,
        emit: true,
        env: { TTSC_BINARY: helper },
        ...(own.length === 0
          ? {}
          : { plugins: own.map(({ config }) => config) }),
        quiet: true,
        tsconfig: at("tsconfig.json"),
        ...options,
      },
      change,
    );
  };
  return {
    /** What a process answers next, in order. */
    answer: (name: string, ...next: Reply[]) => replies.set(name, next),
    at,
    close: () => session.close(),
    compiler,
    dispose: () => session.dispose(),
    index,
    installation,
    judgeRewrite: (file: string) => session.judgeRewrite(file),
    log,
    /** Where the last cycle's unresolved imports are looked for. */
    lookups: () => session.unresolvedLookups(),
    other,
    /** Whether the last compiler run found a state of an earlier one. */
    resumed: () => resumed,
    run,
    setProgram: (files: readonly string[]) => (program = files),
    setStatus: (next: number) => (status = next),
    /** Whether every file seems to stay as it was last seen. */
    setStill: (next: boolean) => (still = next),
    /** The files one cycle asked about to prove its compiler. */
    stamped,
    starts,
    state: () => state,
    /** What one cycle asked and started, in order. */
    steps: async (
      change: ResidentCheckWatchChange,
      options?: RunBuildOptions,
    ): Promise<string[]> => {
      await run(change, options);
      return [...log];
    },
  };
}

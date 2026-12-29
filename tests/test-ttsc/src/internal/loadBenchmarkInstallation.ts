import type { ChildProcess } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { compileFunction } from "node:vm";
import ts from "ts-legacy";

import type { TtscBenchmarkPerformanceReleaseInstallation as Installation } from "../../../../benchmarks/performance/src/TtscBenchmarkPerformanceReleaseInstallation.ts";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Load the release runner once per case. Supply local command and sampler
 * answers without starting the installer or changing the worker environment.
 */
export function loadBenchmarkInstallation() {
  const file = path.join(
    TestProject.WORKSPACE_ROOT,
    "benchmarks/performance/src/TtscBenchmarkPerformanceReleaseInstallation.ts",
  );
  const javascript = ts.transpileModule(fs.readFileSync(file, "utf8"), {
    compilerOptions: {
      esModuleInterop: true,
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
    },
  }).outputText;
  const require = createRequire(file);
  const load = compileFunction(javascript, ["exports", "require", "process"]);
  const root = TestProject.tmpdir("release-");
  return (options: {
    spawn?: (
      command: string,
      args: readonly string[],
      options: { env: NodeJS.ProcessEnv; cwd: string },
    ) => unknown;
    ready?: () => Promise<unknown>;
    env?: NodeJS.ProcessEnv;
    variants?: Installation["variants"];
  }): Installation => {
    const entry = {} as {
      TtscBenchmarkPerformanceReleaseInstallation: typeof Installation;
    };
    const resolve = (id: string) => {
      if (id === "node:child_process") return { spawn: options.spawn };
      if (id === "./TtscBenchmarkPerformanceReleaseMemory.ts")
        return {
          TtscBenchmarkPerformanceReleaseMemory: { ready: options.ready },
        };
      if (id === "./TtscBenchmarkPerformanceReleaseTree.ts")
        return {
          TtscBenchmarkPerformanceReleaseTree: {
            end: (child: ChildProcess) => child.kill("SIGKILL"),
          },
        };
      // The constructor's installer and package helpers are never used.
      if (id.startsWith("./")) return {};
      return require(id);
    };
    load(entry, resolve, {
      execPath: process.execPath,
      env: options.env ?? process.env,
    });
    return Object.assign(
      Object.create(
        entry.TtscBenchmarkPerformanceReleaseInstallation.prototype,
      ),
      { root, variants: options.variants },
    );
  };
}

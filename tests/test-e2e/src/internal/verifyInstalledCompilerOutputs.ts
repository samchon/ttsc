import assert from "node:assert/strict";
import fs from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { E2eProcessTrace } from "../../../utils/src/E2eProcessTrace";
import type { InstalledSdk } from "./InstalledSdk";

/**
 * Verifies the packed compiler checks and emits through each project's target.
 *
 * 1. Compare the selected compiler with the project's installed dependency.
 * 2. Check an invalid assignment and require its diagnostic.
 * 3. Correct the assignment, emit its JavaScript and run the output.
 *
 * @evidence contracts/testing.md#behavioral-verification The packed resolver reports each project's compiler path, and the packed launcher reaches the actual compiler to report TS2322 and then emit runnable CommonJS.
 * @evidence contracts/testing.md#independent-expectations The direct installed manifest and its platform dependency supply the expected paths. A literal string-to-number assignment and then the numeric literal 42 prescribe the diagnostic and executed value.
 * @evidence contracts/testing.md#distinguishing-cases The 7.0 dependency and the 7.1 alias each own a physical manifest and native compiler. A type error followed by a valid program distinguishes check failure and successful publication.
 * @evidence contracts/testing.md#execution-ownership The packaging.compiler-outputs callback passes its installed SDK and both selected leaves. Each direct child settles before the next assertion or edit.
 * @evidence contracts/e2e.md#necessary-boundary The packed launcher and project-local npm packages determine which native compiler handles the real request. A source resolver test can check selection policy without observing this installed connection.
 * @evidence contracts/e2e.md#shared-execution The two prepared compiler leaves and one packed CLI supply both probes. Each type check and emit needs a separate command because their source and effects differ.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity Each probe owns a child directory under its target project. The invalid file produces no output, and the repaired file supplies the sole execution output before the SDK owner removes the installation.
 * @evidence contracts/e2e.md#preserved-coverage The dual-target probe keeps its native-plugin link and cache assertions. This callback additionally observes plain compiler diagnostics, emitted bytes and Node execution through the same installed compiler leaves.
 */
export function verifyInstalledCompilerOutputs(
  sdk: InstalledSdk.Workspace,
  projects: Readonly<Record<"7.0" | "7.1", string>>,
): void {
  const { resolveTsgo } = sdk.fromSdk(
    path.join(sdk.sdk, "lib/compiler/internal/resolveTsgo.js"),
  ) as typeof import("../../../../packages/ttsc/lib/compiler/internal/resolveTsgo");
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) =>
        ![
          "NODE_PATH",
          "NODE_OPTIONS",
          "TTSC_BINARY",
          "TTSC_TSGO_BINARY",
        ].includes(key.toUpperCase()),
    ),
  );
  for (const line of ["7.0", "7.1"] as const) {
    const project = projects[line];
    const anchor = line === "7.0" ? sdk.root : project;
    const name = line === "7.0" ? "typescript" : "@typescript/native";
    const manifest = fs.realpathSync.native(
      path.join(anchor, "node_modules", name, "package.json"),
    );
    const platform = createRequire(manifest).resolve(
      `@typescript/typescript-${sdk.target}/package.json`,
    );
    const executable = path.join(
      path.dirname(platform),
      "lib",
      `tsc${sdk.suffix}`,
    );
    const selected = resolveTsgo({ cwd: project, env: {} });
    assert.equal(fs.realpathSync.native(selected.packageJson), manifest);
    assert.equal(
      fs.realpathSync.native(selected.binary),
      fs.realpathSync.native(executable),
    );

    const cwd = path.join(project, "emit-probe");
    fs.mkdirSync(cwd);
    fs.writeFileSync(
      path.join(cwd, "tsconfig.json"),
      JSON.stringify({
        compilerOptions: {
          module: "NodeNext",
          outDir: "dist",
          strict: true,
          types: [],
        },
        files: ["main.cts"],
      }),
    );
    const file = path.join(cwd, "main.cts");
    const output = path.join(cwd, "dist", "main.cjs");
    const run = (command: string, args: string[]) => {
      const result = E2eProcessTrace.spawnSync(
        process.execPath,
        [command, ...args],
        {
          cwd,
          env,
          encoding: "utf8",
          windowsHide: true,
        },
      );
      assert.ifError(result.error);
      assert.equal(result.signal, null);
      assert.notEqual(result.status, null);
      return result;
    };
    fs.writeFileSync(
      file,
      'const result: number = "wrong";\nconsole.log(result);\n',
    );
    const rejected = run(sdk.installedTtsc, ["--noEmit"]);
    assert.notEqual(
      rejected.status,
      0,
      `TypeScript ${line} must reject the authored type error`,
    );
    assert.match(rejected.stdout + rejected.stderr, /\bTS2322\b/);
    assert.equal(fs.existsSync(output), false);
    fs.writeFileSync(
      file,
      "const result: number = 42;\nconsole.log(result);\n",
    );
    const built = run(sdk.installedTtsc, ["--emit"]);
    assert.equal(built.status, 0, built.stdout + built.stderr);
    const executed = run(output, []);
    assert.equal(executed.status, 0, executed.stdout + executed.stderr);
    assert.equal(executed.stdout.trim(), "42");
  }
}

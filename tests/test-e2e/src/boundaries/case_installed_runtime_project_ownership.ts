import { TestFailureLedger, TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { E2eProcessTrace } from "../../../utils/src/E2eProcessTrace";
import { isOrdinarilyClosedReadonlyLauncher } from "../../../utils/src/isOrdinarilyClosedReadonlyLauncher";
import { runtimeTraceDirectory } from "../batch/runtimeTraceDirectory";
import { FixtureFiles } from "../internal/FixtureFiles";
import {
  maxFunctionCount,
  physicalRealpath,
  runTtsxWithCoverage,
  sourceMapSourcePath,
} from "../internal/ttsc/internal/ttsx-source-map";

/**
 * Verifies ttsx preserves compiler project ownership through a linked root and
 * emits ordinary installed dependencies with their own options and maps.
 *
 * 1. Create a consumer whose `rootDir` links to sources with an ambient type.
 * 2. Add the real excluded package entry, which has a type error and uses a legacy
 *    decorator under `noEmitOnError`.
 * 3. Import a mapped dependency with unused parameters and locals in its own
 *    config.
 * 4. Run the packed launcher and verify the ambient, decorator and V8 map
 *    witnesses.
 *
 * @evidence contracts/testing.md#behavioral-verification The packaged ttsx launch compiles the linked consumer and loads both TypeScript dependencies through actual Node resolution. The printed tag and decorator callback arity come from emitted code. V8 records the mapped dependency's executed function and actual source-map data.
 * @evidence contracts/testing.md#independent-expectations The ambient file authorizes the literal tag. The legacy method decorator receives three arguments under its package options. The mapped dependency's physical authored path identifies the V8 map source.
 * @evidence contracts/testing.md#distinguishing-cases The consumer includes an ambient declaration through the linked root. One erroneous package retains its decorator mode despite noEmitOnError. Another package's own unused diagnostics still permit execution and a readable inline map.
 * @evidence contracts/testing.md#execution-ownership The boundary runner supplies the installed launcher and selected compiler project to this callback on each required runtime cell.
 * @evidence contracts/e2e.md#necessary-boundary Native project selection through a directory alias, emitted decorator code and V8's consumption of a served map require the installed runtime.
 * @evidence contracts/e2e.md#shared-execution One coverage-instrumented launch uses the prepared SDK and selected TypeScript installation for all three authored project witnesses.
 * @evidence contracts/e2e.md#state-isolation-and-reuse-validity The probe owns a fresh subproject, target directory and cache. It unlinks the directory alias before removing the subproject. The installation owner retains the subproject when launcher closure is unresolved.
 * @evidence contracts/e2e.md#preserved-coverage Retains the linked-root tag and ambient membership, excluded package decorator arity, and the mapped dependency's served script, non-null map and physical source path.
 */
export async function case_installed_runtime_project_ownership(input: {
  project: string;
  launcher: string;
  retain: (reason: string) => void;
}): Promise<void> {
  const root = fs.mkdtempSync(path.join(input.project, "runtime-project-"));
  const alias = path.join(root, "src");
  let linked = false;
  let joined = true;
  await new TestFailureLedger().run(
    () => {
      const source = FixtureFiles.read(
        "ttsc/ttsx_compiles_the_whole_project_when_rootdir_is_a_symlink/inputs-1",
      );
      const consumer = FixtureFiles.read(
        "ttsc/ttsx_emits_an_installed_package_root_whose_config_sets_no_emit_on_error/inputs-1",
      );
      const mapped = FixtureFiles.read(
        "ttsc/ttsx_dependency_own_type_diagnostics_do_not_fail_the_run_while_inlining_its_map/inputs-1",
      );
      TestProject.writeFiles(root, {
        ...source,
        ...Object.fromEntries(
          [...Object.entries(consumer), ...Object.entries(mapped)].filter(
            ([file]) => file.startsWith("node_modules/"),
          ),
        ),
        "sources/main.ts": [
          source["sources/main.ts"],
          consumer["src/main.ts"],
          mapped["src/main.ts"],
        ].join("\n"),
      });
      fs.symlinkSync(path.join(root, "sources"), alias, "junction");
      linked = true;
      const env = { ...process.env };
      for (const name of Object.keys(env))
        if (
          /^(?:NODE_OPTIONS$|NODE_PATH$|TTSC_(?:BINARY|TSGO_BINARY|CACHE_DIR)$|TTSX_(?:RUNTIME_|DISABLE_CACHE$))/i.test(
            name,
          )
        )
          delete env[name];
      const coverage = path.join(root, "coverage");
      fs.mkdirSync(coverage);
      const result = runTtsxWithCoverage(
        root,
        "src/main.ts",
        {},
        (_launcher, args, options) => {
          const child = E2eProcessTrace.spawnSync(
            process.execPath,
            [input.launcher, "--no-plugins", ...args],
            {
              cwd: root,
              env: {
                ...env,
                ...options.env,
                TTSC_CACHE_DIR: path.join(root, "cache"),
                TTSC_E2E_TRACE: runtimeTraceDirectory(
                  root,
                  "runtime-project-ownership",
                ),
              },
              encoding: "utf8",
              windowsHide: true,
            },
          );
          joined = isOrdinarilyClosedReadonlyLauncher(child);
          if (!joined) {
            input.retain(
              `Installed runtime project ownership launcher did not join in ${root}`,
            );
            throw new Error(
              "Installed runtime project ownership launcher did not settle",
              { cause: child.error ?? child.signal },
            );
          }
          return child;
        },
        coverage,
      );
      assert.equal(result.status, 0, result.stdout + result.stderr);
      assert.deepEqual(result.stdout.trim().split(/\r?\n/), [
        "ran-under-the-project",
        "arguments=3",
      ]);
      assert.doesNotMatch(result.stderr, /Cannot find name 'BUILD_TAG'/);
      const file = "node_modules/built-dep/src/index.ts";
      const script = result.scriptEndingWith(file);
      assert.ok(script, "V8 must record the installed dependency");
      assert.ok(script.sourceMap, "V8 must load the inline dependency map");
      assert.ok(maxFunctionCount(script, "greet") > 0);
      const mappedPath = sourceMapSourcePath(script);
      assert.ok(mappedPath && path.isAbsolute(mappedPath));
      const real = physicalRealpath(path.join(root, file));
      if (process.platform === "win32")
        assert.equal(mappedPath.toLowerCase(), real.toLowerCase());
      else assert.equal(mappedPath, real);
    },
    [
      () => {
        if (!joined) return;
        if (linked) fs.unlinkSync(alias);
        fs.rmSync(root, { recursive: true });
      },
    ],
    "Installed runtime project ownership and fixture cleanup failed",
  );
}

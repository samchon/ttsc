import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { BuildExecution } from "../../../../../packages/ttsc/src/compiler/internal/build/BuildExecution";
import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { RuntimeBuildInputs } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildInputs";
import { TestProject } from "../../../../utils/src/TestProject";
import { AuthoredCompiler } from "../../internal/AuthoredCompiler";

/**
 * Verifies only compiler emits can ask for previous outputs. Retaining those
 * records through a native transform kept every refused job live (#3330).
 *
 * 1. Select a transform, both stages, a check alone and a plain compiler.
 * 2. Publish a record with incremental state and move its input.
 * 3. Reopen check state and request every available emit seed.
 * 4. Require compiler seeds to reuse the lookup read and the previous bytes.
 *
 * @evidence contracts/testing.md#behavioral-verification The runtime input factory selects the operations the store gives a rebuilding producer. The producer opens check state and reads real seeded files.
 * @evidence contracts/testing.md#independent-expectations A native transform owns its emit. Only the compiler can use the prior script and build information.
 * @evidence contracts/testing.md#distinguishing-cases A check alone still permits compiler emit. A check before a transform must keep its own state without enabling emit seeds.
 * @evidence contracts/testing.md#execution-ownership An authored compiler supplies the selected package. The project and run directories belong to this in-process unit.
 */
export function test_runtimebuildcache_limits_seeding_to_compiler_emits(): void {
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "package.json": "{}",
      "tsconfig.json": '{"files":["main.ts"]}',
      "main.ts": "export {};",
    }),
  );
  const compiler = new AuthoredCompiler(root);
  const execution = compiler.run(() =>
    BuildExecution.resolveExecutionContext({
      cwd: root,
      env: { TTSC_TSGO_BINARY: undefined },
      plugins: false,
    }),
  );
  const lanes: ("check" | "transform")[][] = [
    ["transform"],
    ["check", "transform"],
    ["check"],
    [],
  ];
  for (const stages of lanes) {
    const lane = stages.join("-") || "plain";
    const directory = path.join(root, lane);
    for (const input of ["first", "second"]) {
      const runDir = path.join(root, lane + "-" + input);
      const emitDir = path.join(runDir, "emit");
      const output = path.join(emitDir, "main.js");
      fs.mkdirSync(emitDir, { recursive: true });
      const proof = compiler.run(() =>
        RuntimeBuildInputs.create(
          {
            emit: true,
            forceEmitProvenance: true,
            isolateOutputsTo: emitDir,
            runtimeCacheDir: directory,
          },
          {
            ...execution,
            nativePlugins: stages.map((stage) => ({
              binary: compiler.binary,
              capabilities: {
                checkObservations: true,
                emitObservations: true,
              } as const,
              config: {},
              kind: "executable" as const,
              source: root,
              stage,
            })),
          },
        ),
      );
      assert.ok(proof);
      const defaults = { incremental: true };
      const selection = { ...defaults, ...proof };
      let reads = 0;
      RuntimeBuildCache.run({
        directory,
        runDir,
        emitDir,
        projectRoot: root,
        incremental: selection.incremental,
        identity: () => lane,
        admit: () => true,
        replay: (result) => (result.stdout === input ? undefined : "main.ts"),
        onDecision: (decision) => {
          reads = decision.documentReads;
        },
        build: (incremental) => {
          const check = incremental!.checkDir!()!;
          const state = path.join(check, "lint-state.json");
          if (input === "second") {
            assert.equal(fs.readFileSync(state, "utf8"), "first");
            if (stages.includes("transform")) {
              assert.equal(
                typeof incremental!.seedEmit,
                "undefined",
                "a native transform must receive only check state",
              );
              assert.equal(incremental!.seedCheckOnly, undefined);
              assert.equal(incremental!.incrementalEmit, undefined);
              assert.deepEqual(fs.readdirSync(emitDir), []);
            } else {
              assert.equal(incremental!.incrementalEmit, true);
              assert.ok(incremental!.seedEmit!());
              assert.equal(fs.readFileSync(output, "utf8"), "first");
            }
          }
          fs.writeFileSync(state, input);
          fs.writeFileSync(output, input);
          fs.writeFileSync(path.join(emitDir, ".ttsc.tsbuildinfo"), "{}");
          return {
            status: 0,
            stdout: input,
            stderr: "",
            diagnostics: [],
            compilerObservations: {},
            emittedSources: { [output]: [path.join(root, "main.ts")] },
          };
        },
      });
      assert.equal(fs.readFileSync(output, "utf8"), input);
      assert.equal(reads, input === "first" ? 0 : 1);
    }
  }
}

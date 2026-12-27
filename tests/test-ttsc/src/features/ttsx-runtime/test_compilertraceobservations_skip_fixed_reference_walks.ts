import assert from "node:assert/strict";
import fs from "node:fs";
import { Session } from "node:inspector/promises";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

import { CompilerTraceObservations } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerTraceObservations";
import { RuntimeInputContents } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import { RuntimeInputProof } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputProof";
import { TestProject } from "../../../../utils/src/TestProject";
import { runCoverageCase } from "../../../../utils/src/internal/runCoverageCase";

/**
 * Verifies that a configured TypeScript 7.1 reference needs no source root
 * inference, even when it omits both rootDir and composite (#3291).
 *
 * 1. Record and replay the same trace with and without a known compiler line.
 * 2. Add an unrelated file that moves only the inferred root.
 * 3. Change the referenced config, a redirected declaration and a missing
 *    resolution candidate independently.
 *
 * @evidence contracts/testing.md#behavioral-verification The trace recorder and replay consume temporary configs, source names and the compiler's resolution messages. V8 counts calls to the source root walk.
 * @evidence contracts/testing.md#independent-expectations TypeScript 7.1 GetCommonSourceDirectory returns the directory of ConfigFilePath before it needs file names. The unknown line retains inference and establishes that the counter sees both calls.
 * @evidence contracts/testing.md#distinguishing-cases Only the fallback observes an unrelated addition. The known line must still detect changes to config and resolution inputs.
 * @evidence contracts/testing.md#execution-ownership A unit owns its project, authored report and in-process profiler. No compiler is launched.
 */
export async function test_compilertraceobservations_skip_fixed_reference_walks(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": JSON.stringify({
        files: ["main.ts"],
        references: [{ path: "./lib" }],
      }),
      "main.ts": "export {};",
      "lib/tsconfig.json": JSON.stringify({ extends: "./base.json" }),
      "lib/base.json": JSON.stringify({ include: ["src", "other"] }),
      "lib/src/main.ts": "export const n = 1;",
      "lib/dist/main.d.ts": "export declare const n: number;",
    }),
  );
  const at = (name: string) => path.join(root, name);
  const config = at("tsconfig.json");
  const reference = at("lib/tsconfig.json");
  const base = at("lib/base.json");
  const declaration = at("lib/dist/main.d.ts");
  const absent = at("preferred.ts");
  const output = [
    `Using compiler options of project reference redirect '${reference}'.`,
    `File '${absent}' does not exist.`,
    declaration,
    at("main.ts"),
  ].join("\n");
  const session = () =>
    RuntimeInputContents.open(config, undefined, RuntimeInputProof.textCodec);
  const capture = (manifestLine?: "7.1") => {
    const contents = session();
    try {
      const observations = CompilerTraceObservations.observe({
        output,
        configPaths: [config],
        configInputs: [],
        compilerArgs: [],
        contents,
        manifestLine,
      });
      assert.ok(observations);
      return observations;
    } finally {
      contents.close();
    }
  };
  const replay = (observations: ReturnType<typeof capture>) => {
    const contents = session();
    try {
      return RuntimeInputProof.replay(observations, at("emit"), contents);
    } finally {
      contents.close();
    }
  };

  const inspector = new Session();
  inspector.connect();
  try {
    await inspector.post("Profiler.enable");
    await inspector.post("Profiler.startPreciseCoverage", {
      callCount: true,
      detailed: true,
    });
    const walks = async () => {
      const { result } = await inspector.post("Profiler.takePreciseCoverage");
      return result
        .filter(({ url }) => url.endsWith("/CompilerRootNames.ts"))
        .flatMap(({ functions }) => functions)
        .filter(({ functionName }) => functionName === "sourceRoot")
        .reduce((sum, { ranges }) => sum + ranges[0]!.count, 0);
    };
    await walks();
    const fixed = capture("7.1");
    assert.equal(replay(fixed), undefined);
    assert.equal(
      await walks(),
      0,
      "a configured reference triggered source root inference",
    );
    assert.equal(fixed[reference]?.sourceRoot, undefined);
    const prior = capture();
    assert.equal(prior[reference]?.sourceRoot, at("lib/src"));
    assert.equal(replay(prior), undefined);
    assert.equal(await walks(), 2);
    await inspector.post("Profiler.stopPreciseCoverage");

    fs.mkdirSync(at("lib/other"));
    fs.writeFileSync(at("lib/other/new.ts"), "export {};");
    assert.equal(replay(fixed), undefined);
    assert.equal(replay(prior), reference);
    for (const file of [base, reference, declaration, absent]) {
      const original = fs.existsSync(file) ? fs.readFileSync(file) : undefined;
      fs.writeFileSync(file, "{}");
      assert.equal(replay(fixed), file);
      if (original) fs.writeFileSync(file, original);
      else fs.unlinkSync(file);
      assert.equal(replay(fixed), undefined);
    }
  } finally {
    inspector.disconnect();
  }
}

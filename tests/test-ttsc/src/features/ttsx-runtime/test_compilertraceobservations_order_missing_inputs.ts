import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { CompilerTraceObservations } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerTraceObservations";
import { RuntimeInputContents } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import { RuntimeInputProof } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputProof";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";

/**
 * Verifies a compile cannot acquire negative answers from later deletions.
 *
 * 1. Remove a referenced config before capture and during its first pause.
 * 2. Remove a whole include tree, a link target and an implicit type root.
 * 3. Confirm a stable missing candidate can still be recorded.
 *
 * @evidence contracts/testing.md#behavioral-verification The real trace generator hashes files and orders directory observations against a filesystem tick.
 * @evidence contracts/testing.md#independent-expectations Files present before the tick cannot have been absent then. A stable missing reference supplies the negative control.
 * @evidence contracts/testing.md#distinguishing-cases Pre-capture deletion, deletion between steps, missing ancestors and a dangling link exercise different paths to a false absence.
 * @evidence contracts/testing.md#execution-ownership This in-process unit owns a temporary tree and an authored file report.
 */
export function test_compilertraceobservations_order_missing_inputs(): void {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsx-missing-inputs-"),
  );
  const at = (file: string) => path.join(root, file);
  const config = at("app/tsconfig.json");
  const source = at("app/main.ts");
  const reference = at("app/lib/tsconfig.json");
  fs.mkdirSync(path.dirname(reference), { recursive: true });
  fs.writeFileSync(source, "export {};");
  fs.writeFileSync(
    config,
    JSON.stringify({ files: ["main.ts"], references: [{ path: "./lib" }] }),
  );
  const capture = (
    remove: () => void,
    paused = false,
    configInputs: string[] = [],
  ) => {
    const clock = new Map([
      [fs.statSync(root, { bigint: true }).dev, nextFilesystemTick()],
    ]);
    const contents = RuntimeInputContents.open(
      config,
      undefined,
      RuntimeInputProof.textCodec,
      clock,
    );
    try {
      const steps = CompilerTraceObservations.observeSteps({
        configPaths: [config],
        configInputs,
        output: source,
        compilerArgs: [],
        manifestLine: "7.1",
        contents,
      });
      if (paused) assert.equal(steps.next().done, false);
      remove();
      for (;;) {
        const step = steps.next();
        if (step.done) return step.value;
      }
    } catch (error) {
      if (error instanceof RuntimeInputContents.UnsettledInput)
        return undefined;
      throw error;
    } finally {
      contents.close();
    }
  };
  const removeReference = () => fs.unlinkSync(reference);
  for (const paused of [false, true]) {
    fs.writeFileSync(reference, '{"compilerOptions":{"composite":true}}');
    assert.equal(
      capture(removeReference, paused),
      undefined,
      "a removed reference supplied a proof",
    );
  }
  assert.equal(capture(() => {})?.[reference]?.fileExists, false);
  fs.writeFileSync(config, '{"files":["main.ts"],"include":["../tree/src"]}');
  fs.mkdirSync(at("tree/src"), { recursive: true });
  assert.equal(
    capture(() => fs.rmSync(at("tree"), { recursive: true })),
    undefined,
  );
  fs.mkdirSync(at("physical/src"), { recursive: true });
  fs.symlinkSync(at("physical"), at("tree"), "junction");
  try {
    assert.equal(
      capture(() => fs.rmSync(at("physical"), { recursive: true })),
      undefined,
    );
  } finally {
    if (process.platform === "win32") fs.rmdirSync(at("tree"));
    else fs.unlinkSync(at("tree"));
  }
  fs.writeFileSync(config, '{"files":["main.ts"]}');
  fs.writeFileSync(at("preset"), "{}");
  assert.equal(
    capture(() => fs.unlinkSync(at("preset")), false, [at("preset")]),
    undefined,
  );
  fs.writeFileSync(
    config,
    '{"files":["main.ts"],"compilerOptions":{"types":["*"]}}',
  );
  fs.mkdirSync(at("node_modules/@types"), { recursive: true });
  assert.equal(
    capture(() => fs.rmSync(at("node_modules"), { recursive: true })),
    undefined,
  );
}

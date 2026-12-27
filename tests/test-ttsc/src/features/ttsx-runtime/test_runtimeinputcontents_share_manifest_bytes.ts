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
 * Verifies manifest projection shares the bytes of a cold or edited input.
 *
 * 1. Compare cold recording with and without a manifest projection.
 * 2. Replay one unchanged manifest and an edit to a scripts field.
 * 3. Change a compiler field and replace a digest-only witness before reuse.
 *
 * @evidence contracts/testing.md#behavioral-verification The trace recorder and replay run on real files. V8 counts native file reader calls and compiler text digests.
 * @evidence contracts/testing.md#independent-expectations The same bytes supply the hash and fields. Only type affects the authored compiler input. An unchanged digest needs no bytes.
 * @evidence contracts/testing.md#distinguishing-cases Cold recording, reused rows, irrelevant edits, relevant edits and a mismatched digest exercise both projection paths.
 * @evidence contracts/testing.md#execution-ownership One unit owns the temporary files, authored trace and in-process profiler.
 */
export async function test_runtimeinputcontents_share_manifest_bytes(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": '{"files":["main.ts"]}',
      "main.ts": "export {};",
      "package.json": '{"type":"module"}',
    }),
  );
  const config = path.join(root, "tsconfig.json");
  const file = path.join(root, "package.json");
  const open = () =>
    RuntimeInputContents.open(config, undefined, RuntimeInputProof.textCodec);
  const manifests: Record<string, string> = {};
  const capture = (project: boolean) => {
    const contents = open();
    try {
      const recorded = CompilerTraceObservations.observe({
        output: path.join(root, "main.ts"),
        configPaths: [config],
        configInputs: [],
        compilerArgs: [],
        contents,
        manifests,
        manifestLine: project ? "7.1" : undefined,
      });
      assert.ok(recorded?.[file]?.readFile?.ok);
      return { [file]: recorded[file]! };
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
      detailed: false,
    });
    const count = async <T>(work: () => T) => {
      await inspector.post("Profiler.takePreciseCoverage");
      const value = work();
      const { result } = await inspector.post("Profiler.takePreciseCoverage");
      const calls = (name: string) =>
        result
          .flatMap(({ functions }) => functions)
          .filter(({ functionName }) => functionName === name)
          .reduce((sum, { ranges }) => sum + ranges[0]!.count, 0);
      return {
        value,
        reads: calls("readFileSync"),
        hashes: calls("compilerInputTextHash"),
      };
    };
    capture(false);
    const whole = await count(() => capture(false));
    const recorded = await count(() => capture(true));
    assert.ok(manifests[file]);
    assert.deepEqual(recorded, whole, "manifest read twice");
    assert.ok(whole.reads >= 3 && whole.hashes >= 3);
    const replay = async (warm: boolean, replace?: string) => {
      const contents = open();
      try {
        if (warm) contents.observe([file]);
        if (replace !== undefined) fs.writeFileSync(file, replace);
        return await count(() =>
          RuntimeInputProof.replay(
            recorded.value,
            path.join(root, "emit"),
            contents,
            [],
            manifests,
          ),
        );
      } finally {
        contents.close();
      }
    };
    assert.deepEqual(await replay(true), {
      value: undefined,
      reads: 0,
      hashes: 0,
    });
    const scripts = '{"type":"module","scripts":{"start":"app"}}';
    fs.writeFileSync(file, scripts);
    for (const warm of [false, true])
      assert.deepEqual(await replay(warm), {
        value: undefined,
        reads: 1,
        hashes: 1,
      });
    fs.writeFileSync(file, '{"type":"commonjs"}');
    assert.deepEqual(await replay(false), { value: file, reads: 1, hashes: 1 });
    assert.notEqual((await replay(true, scripts)).value, undefined);
  } finally {
    inspector.disconnect();
  }
}

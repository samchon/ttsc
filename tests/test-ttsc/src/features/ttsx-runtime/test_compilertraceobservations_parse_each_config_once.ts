import assert from "node:assert/strict";
import path from "node:path";
import { isMainThread } from "node:worker_threads";

import { CompilerTraceObservations } from "../../../../../packages/ttsc/src/compiler/internal/build/CompilerTraceObservations";
import { RuntimeInputContents } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import { RuntimeInputProof } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputProof";
import { TestProject } from "../../../../utils/src/TestProject";
import { runCoverageCase } from "../../../../utils/src/internal/runCoverageCase";
import { countCalls } from "../../internal/countCalls";

/**
 * Verifies recording a compile parses each config of the project once, and its
 * replay only the one whose source root it derives.
 *
 * The recorder reads one chain of configs for includes, extensions, references
 * and source roots, and parsed the files again for each (samchon/ttsc#2456).
 *
 * 1. Record a project that refers to another one, for a compiler whose rule for
 *    the source root nobody knows, and count the parses.
 * 2. Replay the record, and count again.
 *
 * @evidence contracts/testing.md#behavioral-verification The production recorder and replay read a real project, and V8 counts the calls of readJsoncFile.
 * @evidence contracts/testing.md#independent-expectations The project has two configs, and one of them has a derived source root.
 * @evidence contracts/testing.md#distinguishing-cases The recording needs both configs and the replay one, so a count of nothing passes for neither.
 * @evidence contracts/testing.md#execution-ownership The case runs in a worker of its own, because the counts belong to its isolate. No compiler starts.
 */
export async function test_compilertraceobservations_parse_each_config_once(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": JSON.stringify({
        include: ["src"],
        references: [{ path: "./lib" }],
      }),
      "src/main.ts": "export {};",
      "lib/tsconfig.json": JSON.stringify({ include: ["src", "other"] }),
      "lib/src/index.ts": "export {};",
    }),
  );
  const config = path.join(root, "tsconfig.json");
  const withContents = <T>(
    use: (contents: RuntimeInputContents.Session) => T,
  ): T => {
    const contents = RuntimeInputContents.open(
      config,
      undefined,
      RuntimeInputProof.textCodec,
    );
    try {
      return use(contents);
    } finally {
      contents.close();
    }
  };
  const parses = (run: () => void): Promise<number> =>
    countCalls("/readJsoncFile.ts", "readJsoncFile", run);

  let proof: ReturnType<typeof CompilerTraceObservations.observe>;
  const recording = await parses(() => {
    proof = withContents((contents) =>
      CompilerTraceObservations.observe({
        output: path.join(root, "src", "main.ts"),
        configPaths: [config],
        configInputs: [],
        compilerArgs: [],
        contents,
      }),
    );
  });
  assert.ok(proof);
  assert.equal(
    proof[path.join(root, "lib", "tsconfig.json")]?.sourceRoot,
    path.join(root, "lib", "src"),
  );
  assert.equal(recording, 2, "the project's config and the reference");

  let moved: string | undefined = "not replayed";
  const replay = await parses(() => {
    moved = withContents((contents) =>
      RuntimeInputProof.replay(proof!, path.join(root, "emit"), contents),
    );
  });
  assert.equal(moved, undefined);
  assert.equal(replay, 1, "the config of the derived root");
}

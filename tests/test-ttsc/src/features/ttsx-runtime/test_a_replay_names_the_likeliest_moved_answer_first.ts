import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeInputContents } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import { RuntimeInputProof } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputProof";
import type { ITtscCompilerTransformation } from "../../../../../packages/ttsc/src/structures/ITtscCompilerTransformation";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a replay with several moved answers names one that moved before,
 * then a source of the user, then a file of an installed package.
 *
 * A replay ends at the first moved answer, and thousands of installed files
 * hardly ever change. Asked first, they would all be read before the one source
 * that was edited.
 *
 * 1. Record a wrong text for a source and for an installed file, and a file that
 *    is not there.
 * 2. Replay with and without the last one named as moved before.
 * 3. Take the source out, and require the installed file.
 *
 * @evidence contracts/testing.md#behavioral-verification The production replay runs over real files with a real content session.
 * @evidence contracts/testing.md#independent-expectations Every recorded answer is wrong by its literal, so the returned path shows the order alone.
 * @evidence contracts/testing.md#distinguishing-cases The same population with and without a former answer, and with and without the source. The installed file stands before the source in the record.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over one temporary tree; no compiler runs.
 */
export function test_a_replay_names_the_likeliest_moved_answer_first(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-replay-"));
  const main = path.join(root, "src", "main.ts");
  const installed = path.join(root, "node_modules", "dep", "index.ts");
  const missing = path.join(root, "nothing");
  for (const file of [main, installed]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "");
  }
  const stale = { readFile: { ok: true as const, hash: "" } };
  const moved: Record<string, ITtscCompilerTransformation.IInputObservation> = {
    [missing]: { fileExists: true },
    [installed]: stale,
    [main]: stale,
  };
  const replay = (first?: readonly string[]): string | undefined => {
    const contents = RuntimeInputContents.open(
      path.join(root, "tsconfig.json"),
      undefined,
      RuntimeInputProof.textCodec,
    );
    try {
      return RuntimeInputProof.replay(
        moved,
        path.join(root, "emit"),
        contents,
        first,
      );
    } finally {
      contents.close();
    }
  };
  assert.equal(replay(), main);
  assert.equal(replay([missing]), missing);
  delete moved[main];
  assert.equal(replay(), installed);
}

import assert from "node:assert/strict";
import path from "node:path";

import { RuntimeInputContents } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import { RuntimeInputProof } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputProof";
import type { ITtscCompilerTransformation } from "../../../../../packages/ttsc/src/structures/ITtscCompilerTransformation";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a moved input ends replay before unrelated work (#3142).
 *
 * 1. Put two changes behind 1,024 absent candidates. Hint both in reverse.
 * 2. Stop an unhinted replay at its first yield and count observation reads.
 * 3. Repair both changes. Require one visit per input and a complete hit.
 *
 * @evidence contracts/testing.md#behavioral-verification Counts observation retrievals during replay and at cancellation.
 * @evidence contracts/testing.md#independent-expectations The named files are absent in an empty directory. A claimed presence must invalidate the proof.
 * @evidence contracts/testing.md#distinguishing-cases Repeated and reversed hints, a missing hint, early interruption and a complete pass distinguish priority from omission.
 * @evidence contracts/testing.md#execution-ownership Local getters and a private empty directory supply all observations. No cache file, compiler or child process runs.
 */
export function test_runtimeinputproof_stops_before_unrelated_observations(): void {
  const root = TestProject.tmpdir("ttsc-replay-");
  const emit = path.join(root, "emit");
  const observations: Record<
    string,
    ITtscCompilerTransformation.IInputObservation
  > = {};
  const seen: string[] = [];
  const changed = new Set<string>();
  const add = (name: string): string => {
    const file = path.join(root, name);
    Object.defineProperty(observations, file, {
      enumerable: true,
      get: () => {
        seen.push(file);
        return { fileExists: changed.has(file) };
      },
    });
    return file;
  };
  for (let i = 0; i < 1024; ++i) add(`missing-${i}.ts`);
  const a = add("a.ts");
  const b = add("b.ts");
  changed.add(a).add(b);
  const hints = [b, path.join(root, "old.ts"), a, b];
  const contents = RuntimeInputContents.open(root, undefined);
  try {
    const replay = () =>
      RuntimeInputProof.replay(observations, emit, contents, hints);
    assert.equal(replay(), a);
    assert.equal(seen.length, 1, "eager observation reads");
    assert.equal(seen[0], a);
    seen.length = 0;
    let listings = 0;
    const counted = new Proxy(observations, {
      ownKeys: (target) => {
        listings++;
        return Reflect.ownKeys(target);
      },
    });
    assert.equal(RuntimeInputProof.replay(counted, emit, contents, [b]), b);
    assert.equal(listings, 0);
    assert.deepEqual(seen.splice(0), [b]);
    const steps = RuntimeInputProof.replaySteps(observations, emit, contents);
    assert.equal(steps.next().done, false);
    assert.ok(seen.length <= 256);
    steps.return(undefined);
    seen.length = 0;
    changed.clear();
    assert.equal(replay(), undefined);
    assert.equal(seen.length, 1026);
    assert.equal(new Set(seen).size, 1026);
  } finally {
    contents.close();
  }
}

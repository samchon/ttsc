import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { setImmediate } from "node:timers/promises";

import { ResidentTransformLineage } from "../../../../packages/ttsc/src/compiler/internal/ResidentTransformLineage";
import { TransformOutputSpill } from "../../../../packages/unplugin/src/core/transform/cache/TransformOutputSpill";
import { TtscTransformPredecessors } from "../../../../packages/unplugin/src/core/transform/cache/TtscTransformPredecessors";
import { readProjectMembershipPolicy } from "../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestProject } from "../../../utils/src/TestProject";

const root = TestProject.tmpdir("spill-owner-");
const tsconfig = path.join(root, "tsconfig.json");
fs.writeFileSync(tsconfig, "{}");
const map = {
  version: 3 as const,
  sources: ["a.ts"],
  names: [],
  mappings: "AAAA",
};
async function join() {
  const first = {
    type: "success" as const,
    typescript: { "a.ts": "x".repeat(8388608), "b.ts": "old" },
    sourceMaps: { "a.ts": map },
  };
  const cached = {
    projectRoot: root,
    tsconfig,
    inputHashes: {},
    projectSnapshotComplete: true,
    membershipPolicy: readProjectMembershipPolicy(tsconfig),
    result: first,
  };
  await TransformOutputSpill.retain(cached, () => true);
  const unpin = TransformOutputSpill.pin(first);
  unpin();
  unpin();
  // A dropped cache never explicitly resets its predecessor pin.
  TtscTransformPredecessors.record(new Map(), "project", cached);
  assert.ok(Object.getOwnPropertyDescriptor(first.typescript, "a.ts")?.get);
  const next = {
    type: "success" as const,
    ...ResidentTransformLineage.join<ResidentTransformLineage.IAnswer>(
      { typescript: { "b.ts": "new" }, delta: { base: "1" } },
      ResidentTransformLineage.hold("1", first),
    ),
  };
  TransformOutputSpill.adopt(next);
  return { retired: new WeakRef(first), next };
}

const { retired, next } = await join();
assert.ok(global.gc);
for (let i = 0; i < 8; ++i) {
  await setImmediate();
  global.gc();
}
assert.equal(
  retired.deref() === undefined,
  true,
  "inherited getters retained the previous result",
);
assert.equal(next.typescript["a.ts"]!.length, 8388608);
assert.deepEqual(next.sourceMaps?.["a.ts"], map);
TransformOutputSpill.release(next);
assert.throws(() => next.typescript["a.ts"], /missing spilled module/);

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscWatchInput } from "../../../../../packages/unplugin/src/core/transform/watch/TtscWatchInput";
import { notifyWatchInputs } from "../../../../../packages/unplugin/src/core/transform/watch/notifyWatchInputs";
import { readProjectMembershipPolicy } from "../../../../../packages/unplugin/src/core/tsconfig/readProjectMembershipPolicy";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a generation offers its inputs as one group, registers them for the
 * module alone where the host refuses, and never groups a linked project.
 *
 * Each module of a linked project is watched under the spelling the host asked
 * for. One group for all of them would name files the host does not know.
 *
 * 1. Offer the group of a plain project to a host that accepts and to one that
 *    refuses.
 * 2. Deliver a linked project by its link, by its real path and by its link again.
 * 3. Assert each delivery names files by its own spelling and reuses the inputs of
 *    that spelling.
 *
 * @evidence contracts/testing.md#behavioral-verification notifyWatchInputs delivers to a recording host, and its complete registrations are compared.
 * @evidence contracts/testing.md#independent-expectations The names of the inputs are literals below the delivered spelling. The host alone decides whether it takes a group.
 * @evidence contracts/testing.md#distinguishing-cases An accepting against a refusing host, a plain against a linked project, and one spelling asked twice against another.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary project and a link to it. No watcher and no compiler runs.
 */
export function test_a_linked_project_joins_no_shared_group(): void {
  const parent = TestProject.physicalPath(TestProject.tmpdir("ttsc-group-"));
  const physical = path.join(parent, "project");
  const linked = path.join(parent, "linked");
  TestProject.writeFiles(physical, {
    "plugin.cjs": "",
    "src/main.ts": "export const value = 1;\n",
    "src/types.d.ts": "",
    "tsconfig.json": '{"include":["src"]}',
  });
  fs.symlinkSync(
    physical,
    linked,
    process.platform === "win32" ? "junction" : "dir",
  );
  const under = (root: string): string[] =>
    ["plugin.cjs", "src/types.d.ts", "tsconfig.json"]
      .map((name) => path.join(root, name))
      .sort();
  const generation = (projectRoot: string) => {
    const tsconfig = path.join(projectRoot, "tsconfig.json");
    return {
      authority: GenerationAuthority.INCOMPLETE,
      projectRoot,
      tsconfig,
      membershipPolicy: readProjectMembershipPolicy(tsconfig),
      inputHashes: {},
      scratchDirectory: path.join(projectRoot, "disposed"),
      result: {
        type: "success" as const,
        typescript: { "src/main.ts": "export const value = 1;\n" },
        hostInputs: ["plugin.cjs", "tsconfig.json"],
        dependencies: { "src/main.ts": ["src/types.d.ts"] },
      },
    };
  };
  const deliver = (
    cached: ReturnType<typeof generation>,
    spelling: string,
    joins: boolean,
  ) => {
    let asked = 0;
    const batches: TtscWatchInput[][] = [];
    notifyWatchInputs(
      {
        reuseWatchInputs: true,
        addWatchFiles: (inputs) => void batches.push([...inputs]),
        watchGeneration: () => {
          ++asked;
          return joins;
        },
      },
      cached,
      path.join(spelling, "src", "main.ts"),
      {
        consulted: [],
        filesystem: DEFAULT_FILESYSTEM_OPERATIONS,
        tsconfig: cached.tsconfig,
      },
    );
    return { asked, batches };
  };
  const files = (batch: readonly TtscWatchInput[]): string[] =>
    batch.map((input) => input.file).sort();
  const plain = generation(physical);
  assert.deepEqual(deliver(plain, physical, true), { asked: 1, batches: [] });
  const refused = deliver(plain, physical, false);
  assert.equal(refused.asked, 1);
  assert.deepEqual(
    refused.batches.map(files),
    [under(physical)],
    "a refused group leaves the module its own registration",
  );
  const through = generation(linked);
  const typed = [linked, physical, linked].map((spelling) => {
    const { asked, batches } = deliver(through, spelling, true);
    assert.equal(asked, 0, "a linked project registers each module alone");
    assert.deepEqual(batches.map(files), [under(spelling)]);
    const input = batches[0]!.find(
      ({ file }) => file === path.join(spelling, "src", "types.d.ts"),
    );
    assert.ok(input !== undefined && Object.isFrozen(input));
    return input;
  });
  assert.equal(typed[0], typed[2], "one spelling reuses its input");
  assert.notEqual(typed[0], typed[1]);
}

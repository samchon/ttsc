import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { RunBuildOptions } from "../../../../../packages/ttsc/src/compiler/internal/build/RunBuildOptions";
import { createWorkspaceProjectChecks } from "../../../../../packages/ttsc/src/launcher/internal/createWorkspaceProjectChecks";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies one cycle's delegated checks visit each reached config once, in
 * queue order, and assemble their output under each config's header.
 *
 * A watch supplies its own per-config check, so the queue, cycle claims,
 * failure reporting and status gating must hold for any supplied check, not
 * only the default one-shot build (samchon/ttsc#1994).
 *
 * 1. Delegate A from the consumer. A reaches B and the consumer, B reaches A.
 * 2. Make B fail with output, and C throw, then require the assembled result.
 * 3. Call the hook again in the same cycle and require no further check. Close a
 *    watch during a check and discard both late output and rejection.
 * 4. Report a member outside the workspace by its link and by its target, and
 *    require both queues to check the link once with its full physical path. An
 *    unavailable path still claims the reported name.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production hook factory with a recording check and compares the configs it was asked to check and the returned result.
 * @evidence contracts/testing.md#independent-expectations Literal per-config reports fix the expected assembly and order. The target directory and file name come from creating the project before linking it.
 * @evidence contracts/testing.md#distinguishing-cases A transitive delegation, a cycle back to the consumer's physical config, the owner config, a repeated delegation, a failing status, a thrown check, a later nonzero status and one config under two names each take a different branch.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc runner calls this named export. The consumer config exists in a TestProject allocation because the hook resolves its directory natively; no compiler starts.
 */
export async function test_workspace_project_checks_visit_each_reached_config_once(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-workspace-checks-"),
  );
  const consumer = path.join(root, "tsconfig.json");
  fs.writeFileSync(consumer, "{}");
  const config = (name: string) =>
    path.join(root, "packages", name, "tsconfig.json");
  const [a, b, c, owner] = ["a", "b", "c", "owner"].map(config) as [
    string,
    string,
    string,
    string,
  ];
  const reaches: Record<string, readonly string[]> = {
    [a]: [b, consumer, a],
    [b]: [a, c],
    [c]: [],
  };
  const outputs: Record<string, TtscBuildResult> = {
    [a]: { diagnostics: [], status: 0, stderr: "", stdout: "a ok\n" },
    [b]: {
      diagnostics: [
        { category: "error", code: 7006, file: b, messageText: "b" },
      ],
      status: 1,
      stderr: "b failed\n",
      stdout: "",
    },
  };
  const checked: string[] = [];
  const hook = createWorkspaceProjectChecks({}, (target, enqueue) => {
    checked.push(target);
    enqueue(target, reaches[target] ?? []);
    if (target === c) throw new Error("c exploded");
    return outputs[target]!;
  });

  const result = hook(consumer, [a, owner], owner);
  assert.deepEqual(checked, [a, b, c], "each reached config checked once");
  assert.equal(result.status, 1, "the first nonzero status gates the cycle");
  assert.equal(result.diagnostics.length, 1);
  assert.equal(result.stdout, `ttsc: ${a}\na ok\n`);
  assert.equal(
    result.stderr,
    `ttsc: ${b}\nb failed\n` + `ttsc: ${c}: c exploded\n`,
  );

  const empty = {
    diagnostics: [],
    status: 0,
    stderr: "",
    stdout: "",
  };
  assert.deepEqual(hook(consumer, [a, b, c], owner), empty);
  assert.deepEqual(
    checked,
    [a, b, c],
    "a repeated delegation is not rechecked",
  );

  const thrown = createWorkspaceProjectChecks({}, () => {
    throw "plain";
  })(consumer, [c]);
  assert.equal(
    thrown.status,
    2,
    "a thrown check without a status fails with 2",
  );
  assert.equal(thrown.stderr, `ttsc: ${c}: plain\n`);

  const ledger = new TestFailureLedger();
  for (const reject of [false, true])
    await ledger.rowAsync(`late ${reject ? "error" : "output"}`, async () => {
      let closing = false;
      const started: string[] = [];
      const watch = createWorkspaceProjectChecks.async(
        async (target) => {
          started.push(target);
          if (reject) throw new Error("watch closed");
          return outputs[target]!;
        },
        () => closing,
      );
      const pending = watch(consumer, [b, a]);
      closing = true;
      assert.deepEqual(await pending, empty);
      assert.deepEqual(started, [b]);
    });
  ledger.throwIfFailed("a closed watch still reported a check");

  // An external member is checked through the workspace's own link to it, and
  // its physical name never starts a second check.
  const target = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-workspace-member-"),
  );
  const physical = path.join(target, "tsconfig.json");
  const logical = path.join(root, "member", "tsconfig.json");
  fs.writeFileSync(physical, "{}");
  fs.symlinkSync(target, path.dirname(logical), "junction");
  const visited: string[] = [];
  const resolved: (string | null)[] = [];
  const visit = (
    target: string,
    enqueue: NonNullable<RunBuildOptions["checkWorkspaceProjects"]>,
    claimed: string | null,
  ): TtscBuildResult => {
    visited.push(target);
    resolved.push(claimed);
    enqueue(target, [physical, logical]);
    return empty;
  };
  createWorkspaceProjectChecks({}, visit)(consumer, [logical, physical]);
  assert.deepEqual(visited.splice(0), [logical]);
  await createWorkspaceProjectChecks.async(async (...args) => visit(...args))(
    consumer,
    [logical, physical],
  );
  assert.deepEqual(visited, [logical]);
  assert.deepEqual(
    resolved,
    [physical, physical],
    "the queue lost the physical config",
  );
  visited.length = 0;
  createWorkspaceProjectChecks({}, visit)(consumer, [physical, logical]);
  assert.deepEqual(visited, [physical], "the link names a checked config");
  const asked: string[] = [];
  const lookup = (name: string) => {
    asked.push(name);
    return name === consumer ? consumer : null;
  };
  const missing = createWorkspaceProjectChecks(
    {},
    (target, _enqueue, claimed) => {
      assert.equal(target, a);
      assert.equal(claimed, null, "the queue lost the failed lookup");
      return outputs[a]!;
    },
    lookup,
  );
  const absent = missing(consumer, [a, owner, a], owner);
  assert.equal(absent.stdout, `ttsc: ${a}\na ok\n`);
  assert.deepEqual(asked, [consumer, owner, a]);
}

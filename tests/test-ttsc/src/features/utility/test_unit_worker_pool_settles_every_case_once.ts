import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { UnitWorkerPool } from "../../../../utils/src/internal/UnitWorkerPool";

/**
 * Verifies the unit worker pool settles every case once, whatever a case does
 * to its worker, and keeps cases out of each other's state.
 *
 * 1. Run cases that kill, exit, abandon or break their worker beside ordinary ones
 *    in two workers, and compare every outcome and its output.
 * 2. Let two cases wait for each other, so only overlapping workers finish.
 * 3. Run three cases that each require a clean state and then spoil it.
 * 4. End a case that never returns.
 *
 * @evidence contracts/testing.md#behavioral-verification The real pool spawns real workers that import authored case files; outcomes and output arrive through its callbacks.
 * @evidence contracts/testing.md#independent-expectations A literal list fixes the outcome of each authored case. Printed markers and recorded temporary folders come from the cases and not from the pool's own accounting.
 * @evidence contracts/testing.md#distinguishing-cases A signal, a successful exit, a promise that never settles, an unhandled rejection, a left exit code, a thrown error, an endless loop and a worker that fails after its last case each differ from an ordinary return. Three state cases on two workers force one worker to run two of them.
 * @evidence contracts/testing.md#execution-ownership The ordinary test-ttsc runner discovers this test. Its Node children run authored modules only, and the report of a worker that fails while it ends shows that the pool joins them; TestProject owns the folder.
 */
export async function test_unit_worker_pool_settles_every_case_once(): Promise<void> {
  const root = TestProject.physicalPath(
    TestProject.tmpdir("ttsc-unit-worker-pool-"),
  );
  const meeting = (self: string, peer: string): string =>
    [
      `fs.writeFileSync(${JSON.stringify(path.join(root, self))}, os.tmpdir());`,
      `while (!fs.existsSync(${JSON.stringify(path.join(root, peer))}))`,
      "  await new Promise((resolve) => setTimeout(resolve, 5));",
    ].join("\n");
  const state = [
    `assert.equal(process.cwd(), ${JSON.stringify(path.join(root, "state"))});`,
    'assert.equal(process.env.UNIT_POOL_GIVEN, "given");',
    "assert.equal(process.env.UNIT_POOL_ADDED, undefined);",
    "delete process.env.UNIT_POOL_GIVEN;",
    'process.env.UNIT_POOL_ADDED = "left";',
    "process.chdir(os.tmpdir());",
  ].join("\n");
  const suites: Record<string, Record<string, string>> = {
    early: {
      test_early_exits: "process.exit(0);",
      test_early_is_killed: 'process.kill(process.pid, "SIGKILL"); for (;;);',
      test_early_leaves_exit_code: "process.exitCode = 3;",
      test_early_never_settles: "await new Promise(() => {});",
      test_early_rejects_unhandled:
        'void Promise.reject(new Error("UNHANDLED_REASON"));',
      test_early_returns: "",
      test_early_throws: 'throw new Error("THROWN_REASON");',
    },
    late: {
      test_late_breaks_its_worker:
        'process.on("exit", () => { process.exitCode = 4; });',
    },
    meeting: {
      test_meeting_a: meeting("a.tmpdir", "b.tmpdir"),
      test_meeting_b: meeting("b.tmpdir", "a.tmpdir"),
    },
    state: { test_state_1: state, test_state_2: state, test_state_3: state },
    hang: { test_hangs: "for (;;);" },
  };
  TestProject.writeFiles(
    root,
    Object.fromEntries(
      Object.entries(suites).flatMap(([suite, cases]) =>
        Object.entries(cases).map(([name, body]) => [
          `${suite}/${name}.ts`,
          [
            'import assert from "node:assert/strict";',
            'import fs from "node:fs";',
            'import os from "node:os";',
            "void [assert, fs, os];",
            `export async function ${name}() {`,
            `console.log("<${name}>");`,
            body,
            "}",
            "",
          ].join("\n"),
        ]),
      ),
    ),
  );

  const run = async (selected: string[], limit: number) => {
    const settled: string[] = [];
    const outputs = new Map<string, string>();
    const broken: string[] = [];
    const noticed = new Set<string>();
    await UnitWorkerPool.run({
      cases: selected.flatMap((suite) =>
        Object.keys(suites[suite]!).map((name) => ({
          file: path.join(root, suite, `${name}.ts`),
          directory: path.join(root, suite),
          seconds: suite === "meeting" ? 100 : 1,
        })),
      ),
      size: 2,
      root,
      environment: {
        ...process.env,
        TTSC_E2E_TRACE: "",
        TTSC_UNIT_TRACE: "",
        UNIT_POOL_GIVEN: "given",
      },
      limit,
      notice: 100,
      onSettled: (unit, results, output) => {
        for (const { name, status } of results)
          settled.push(`${name} ${status}`);
        outputs.set(path.basename(unit.file, ".ts"), output);
      },
      onNotice: (unit) => noticed.add(path.basename(unit.file, ".ts")),
      onBroken: (message) => broken.push(message),
    });
    return { settled: settled.sort(), outputs, broken, noticed };
  };

  const ordinary = await run(["early", "late", "meeting", "state"], 120_000);
  assert.deepEqual(
    ordinary.settled,
    [
      "test_early_exits failed",
      "test_early_is_killed failed",
      // The test itself returned; what it left behind is a failure of its own.
      "test_early_leaves_exit_code failed",
      "test_early_leaves_exit_code returned",
      "test_early_never_settles failed",
      "test_early_rejects_unhandled failed",
      "test_early_returns returned",
      "test_early_throws failed",
      "test_late_breaks_its_worker returned",
      "test_meeting_a returned",
      "test_meeting_b returned",
      "test_state_1 returned",
      "test_state_2 returned",
      "test_state_3 returned",
    ],
    [...ordinary.outputs.values(), ...ordinary.broken].join("\n"),
  );
  for (const [name, output] of ordinary.outputs)
    assert.deepEqual(output.match(/<test_\w+>/g), [`<${name}>`], output);
  assert.match(
    ordinary.outputs.get("test_early_rejects_unhandled")!,
    /UNHANDLED_REASON/,
  );
  assert.match(ordinary.outputs.get("test_early_throws")!, /THROWN_REASON/);
  assert.equal(ordinary.broken.length, 1, ordinary.broken.join("\n"));
  assert.match(ordinary.broken[0]!, /exit code 4.*test_late_breaks_its_worker/);

  const folders = ["a.tmpdir", "b.tmpdir"].map((name) =>
    fs.readFileSync(path.join(root, name), "utf8"),
  );
  assert.notEqual(folders[0], folders[1]);
  for (const folder of folders) assert.equal(path.dirname(folder), root);

  const hanging = await run(["hang"], 1_000);
  assert.deepEqual(hanging.settled, ["test_hangs failed"]);
  assert.match(hanging.outputs.get("test_hangs")!, /ran longer than/);
  assert.deepEqual([...hanging.noticed], ["test_hangs"]);
  assert.deepEqual(hanging.broken, []);
}

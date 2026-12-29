import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import type { UnitWorkerPool } from "../../../../utils/src/internal/UnitWorkerPool";
import { createUnitRefusals } from "../../../../utils/src/internal/createUnitRefusals";
import { guardUnitListeners } from "../../../../utils/src/internal/guardUnitListeners";
import { serveUnitCases } from "../../../../utils/src/internal/serveUnitCases";

/**
 * Verifies a unit worker reports the truth about each file it is given and
 * leaves nothing of one file to the next.
 *
 * 1. Hand it files that miss, misname or misuse their export, throw or start a
 *    process, at import and in the case, at once and in the turn of the event
 *    loop after it, between files that return or skip.
 * 2. Deliver the commands in parts that end inside a line and inside a character,
 *    accept the reports in parts, and compare every report and receipt.
 * 3. Change the environment, the folder and the exit code in one file, also after
 *    it returned, and read them in the next. Let a case leave a deed for after
 *    its report, while the next file runs and after the last one, or for a
 *    listener that the next file calls, and require its own name, file and
 *    stack on the report.
 * 4. End the work by command, end the pipe as POSIX and as Windows do, and fail it
 *    in another way.
 *
 * @evidence contracts/testing.md#behavioral-verification The real loop imports authored files and runs their exports; the case supplies the pipe, the process state and the trace, and reads what arrives there. A real record of refusals, of the case's own, tells whose each deed is.
 * @evidence contracts/testing.md#independent-expectations Literal lists fix each file's results and receipts. Node documents a closed pipe as a read of zero bytes, and Windows reports it as EOF or ECONNRESET.
 * @evidence contracts/testing.md#distinguishing-cases Four files that cannot run, a swallowed refusal, one in the turn after the import or the case that must not reach the next case, one after the case was reported, one in a listener against one of the case that emits, a thrown error with a cause, a left exit code, a skip and a file with a second test each differ from a plain return. An import of 1,500 ms is named and one of 499 ms is not. Values added, removed, changed and set after the return must all be restored.
 * @evidence contracts/testing.md#execution-ownership An in-process unit; TestProject owns the files. Scheduling, limits, the verdict on a refused deed and the ends of a worker belong to test_unit_worker_pool_settles_every_case_once.
 */
export async function test_unit_worker_isolates_and_reports_each_file(): Promise<void> {
  const root = path.join(TestProject.tmpdir("ttsc-unit-worker-"), "유닛 #1");
  fs.mkdirSync(root);
  const sources: Record<string, string> = {
    test_missing: "export {};",
    test_misnamed: 'export const test_other = () => host.ran.push("misnamed");',
    test_noncallable: 'export const test_noncallable = "value";',
    test_import_throws:
      'throw new Error("AUTHORED_IMPORT", { cause: new Error("AUTHORED_ROOT") });',
    test_import_starts: `host.start("go version");
export const test_import_starts = () => host.ran.push("import_starts");`,
    test_import_starts_late: `setImmediate(() => host.start("go list"));
export const test_import_starts_late = () => host.ran.push("import_late");`,
    test_healthy: `host.advance(1_500);
export const test_healthy = async () => { host.ran.push("healthy"); };
export const helper = () => host.ran.push("helper");
export const test_value = 1;
export const test_second = () => { host.advance(25); host.ran.push("second"); return true; };`,
    test_skips: `host.advance(499);
export const test_skips = async () => false;`,
    test_throws: `export const test_throws = async () => {
  throw new Error("AUTHORED_FAILURE", { cause: new Error("AUTHORED_CAUSE") });
};
export const test_throws_then_returns = () => { host.ran.push("then_returns"); };`,
    test_swallows: `export const test_swallows = () => {
  host.start("go env");
  host.start("git");
  return false;
};`,
    test_swallows_late: `export const test_swallows_late = () => {
  setImmediate(() => host.start("go build"));
};
export const test_swallows_late_then_returns = () => { host.ran.push("after_late"); };`,
    test_leaves: `export const test_leaves = () => {
  host.left = new Promise((resolve) => {
    setImmediate(() => setImmediate(() => { host.start("a leftover"); resolve(); }));
  });
};`,
    test_follows: `export const test_follows = async () => {
  await host.left;
  host.ran.push("follows");
};`,
    test_listens: `export const test_listens = () => {
  const swallow = () => host.start("a listener");
  host.emitter.on("event", swallow);
  host.emitter.once("event", swallow);
  host.target.addEventListener("event", swallow);
};`,
    test_emits: `export const test_emits = () => {
  host.emitter.emit("event");
  host.target.dispatchEvent(new Event("event"));
  host.start("its own");
};`,
    test_exit_code:
      "export const test_exit_code = () => { host.state.exitCode = 3; };",
    test_changes: `export const test_changes = async () => {
  const { env } = host.state;
  env.ADDED = "1";
  env.CHANGED = "after";
  delete env.REMOVED;
  host.state.chdir("elsewhere");
  setImmediate(() => { env.LATE = "1"; });
};`,
    test_observes: `export const test_observes = () => {
  const { env, exitCode } = host.state;
  host.ran.push(JSON.stringify([env, host.state.cwd(), exitCode ?? null]));
};`,
  };
  TestProject.writeFiles(root, {
    "host.mjs": "export const host = {};\n",
    ...Object.fromEntries(
      Object.entries(sources).map(([name, text]) => [
        `${name}.ts`,
        `import { host } from "./host.mjs";\nvoid host;\n${text}\n`,
      ]),
    ),
  });
  const { host: shared } = (await import(
    pathToFileURL(path.join(root, "host.mjs")).href
  )) as { host: Record<string, unknown> };

  /** Serve the files, and then the end command or what the closed pipe does. */
  const serve = async (
    names: string[],
    closed?: () => number,
  ): Promise<{
    ran: string[];
    entered: string[];
    printed: string[];
    receipts: string[];
    /** Every report so far, in one line each but for the results of a file. */
    reports: () => (string | string[])[];
    /** Reported durations for settled cases, keyed by case name. */
    durations: () => Record<string, number>;
    state: { exitCode: number | undefined };
  }> => {
    const ran: string[] = [];
    const entered: string[] = [];
    const printed: string[] = [];
    const receipts: string[] = [];
    const strays: string[] = [];
    const { bind, enter, refuse } = createUnitRefusals((deed) =>
      strays.push(deed),
    );
    // Classes of its own, so the guard of this very worker stays as it is.
    class Emitter extends EventEmitter {}
    class Target extends EventTarget {}
    guardUnitListeners({ EventEmitter: Emitter, EventTarget: Target }, bind);
    let directory = "package";
    let clock = 0;
    const state = {
      env: { KEPT: "1", CHANGED: "before", REMOVED: "1" } as NodeJS.ProcessEnv,
      exitCode: undefined as number | undefined,
      cwd: () => directory,
      chdir: (next: string) => void (directory = next),
    };
    Object.assign(shared, {
      ran,
      state,
      emitter: new Emitter(),
      target: new Target(),
      // A product that swallows what the guard throws.
      start: (command: string) => {
        try {
          refuse(`start ${command}`);
        } catch {}
      },
      advance: (milliseconds: number) => void (clock += milliseconds),
    });
    let commands: Buffer = Buffer.from(
      [
        ...names.map((name) => ({ file: path.join(root, `${name}.ts`) })),
        ...(closed ? [] : [{}]),
      ]
        .map((command) => `${JSON.stringify(command)}\n`)
        .join(""),
    );
    let written: Buffer = Buffer.alloc(0);
    let invocations = 0;
    await serveUnitCases({
      read: (buffer) => {
        if (!commands.length) {
          assert.ok(closed, "The worker read on after its end command");
          return closed();
        }
        const length = commands.copy(buffer, 0, 0, 7);
        commands = commands.subarray(length);
        return length;
      },
      write: (bytes) => {
        const part = bytes.subarray(0, 5);
        written = Buffer.concat([written, part]);
        return part.length;
      },
      print: (text) => void printed.push(text),
      now: () => clock,
      enterCase: (name, onRefused) => {
        entered.push(name);
        return enter(name, onRefused);
      },
      state,
      pid: 7,
      trace: {
        begin: () => String(++invocations),
        record: (event, invocation, { pid, data }) => {
          const { phase, name, outcome } = data as Record<string, string>;
          assert.equal(pid, 7);
          receipts.push(
            [invocation, event, name, phase ?? outcome]
              .filter(Boolean)
              .join(" "),
          );
        },
      },
    });
    return {
      ran,
      entered,
      printed,
      receipts,
      state,
      durations: () => {
        const result: Record<string, number> = {};
        for (const line of written
          .toString("utf8")
          .split("\n")
          .filter(Boolean)) {
          const report = JSON.parse(line) as UnitWorkerPool.Report;
          if (report.type === "settled")
            for (const item of report.results)
              result[item.name] = item.milliseconds;
        }
        return result;
      },
      reports: () => {
        assert.deepEqual(strays, [], "every deed here belongs to a case");
        return written
          .toString("utf8")
          .split("\n")
          .filter(Boolean)
          .map((line) => JSON.parse(line) as UnitWorkerPool.Report)
          .map((report) => {
            if (report.type === "settled")
              return report.results.map(
                ({ name, status }) => `${name} ${status}`,
              );
            const { by, deed, stack } = report;
            assert.ok(by);
            assert.equal(path.dirname(by.file), root);
            const file = path.basename(by.file);
            assert.ok(stack.includes(file), stack);
            return `${file}: ${by.name} tried to ${deed}`;
          });
      },
    };
  };

  const apart = ["test_leaves", "test_follows", "test_listens", "test_emits"];
  const names = Object.keys(sources).filter((name) => !apart.includes(name));
  const all = await serve(names);
  assert.equal(all.state.exitCode, undefined);
  assert.equal(all.durations().test_second, 25);
  // Each deed is told before the file settles, and the outcome stays the case's.
  assert.deepEqual(all.reports(), [
    ["test_missing failed"],
    ["test_misnamed failed"],
    ["test_noncallable failed"],
    ["test_import_throws failed"],
    "test_import_starts.ts: test_import_starts tried to start go version",
    ["test_import_starts returned"],
    "test_import_starts_late.ts: test_import_starts_late tried to start go list",
    ["test_import_starts_late returned"],
    ["test_healthy returned", "test_second returned"],
    ["test_skips skipped"],
    ["test_throws failed", "test_throws_then_returns returned"],
    "test_swallows.ts: test_swallows tried to start go env",
    "test_swallows.ts: test_swallows tried to start git",
    ["test_swallows skipped"],
    "test_swallows_late.ts: test_swallows_late tried to start go build",
    ["test_swallows_late returned", "test_swallows_late_then_returns returned"],
    ["test_exit_code returned", "test_exit_code failed"],
    ["test_changes returned"],
    ["test_observes returned"],
  ]);
  assert.deepEqual(all.ran, [
    "import_starts",
    "import_late",
    "healthy",
    "second",
    "then_returns",
    "after_late",
    JSON.stringify([
      { KEPT: "1", CHANGED: "before", REMOVED: "1" },
      "package",
      null,
    ]),
  ]);

  // Each failure is printed once, with every cause, and so is a slow import.
  const expected = [
    ["Missing callable export test_missing in"],
    ["Missing callable export test_misnamed in"],
    ["Missing callable export test_noncallable in"],
    ["Test import failed", "AUTHORED_IMPORT", "AUTHORED_ROOT"],
    [`test_healthy took ${(1_500).toLocaleString()} ms to import`],
    ["Test failed: test_throws", "AUTHORED_FAILURE", "AUTHORED_CAUSE"],
    ["Test left process.exitCode 3"],
  ];
  assert.equal(all.printed.length, expected.length, all.printed.join("\n"));
  for (const [index, parts] of expected.entries())
    for (const part of parts)
      assert.ok(all.printed[index]!.includes(part), all.printed[index]);

  // The guard opens each file under its own name and then each test.
  assert.deepEqual(all.entered.slice(3, 10), [
    "test_import_throws",
    "test_import_starts",
    "test_import_starts",
    "test_import_starts_late",
    "test_import_starts_late",
    "test_healthy",
    "test_healthy",
  ]);

  // A deed that comes after its file settled keeps its origin, while another
  // file runs and also when nothing is served any more.
  const leftover = "test_leaves.ts: test_leaves tried to start a leftover";
  const leaving = await serve(["test_leaves", "test_follows"]);
  assert.deepEqual(leaving.ran, ["follows"]);
  assert.deepEqual(leaving.reports(), [
    ["test_leaves returned"],
    leftover,
    ["test_follows returned"],
  ]);
  const last = await serve(["test_leaves"]);
  await shared.left;
  assert.deepEqual(last.reports(), [["test_leaves returned"], leftover]);

  // A listener left on a shared emitter acts for the case that added it, not
  // for the one that emits (samchon/ttsc#2889).
  const listener = "test_listens.ts: test_listens tried to start a listener";
  const listening = await serve(["test_listens", "test_emits"]);
  assert.deepEqual(listening.reports(), [
    ["test_listens returned"],
    listener,
    listener,
    listener,
    "test_emits.ts: test_emits tried to start its own",
    ["test_emits returned"],
  ]);

  const receipts = await serve(
    ["test_import_throws", "test_healthy", "test_skips", "test_throws"],
    () => {
      throw Object.assign(new Error("closed"), { code: "EOF" });
    },
  );
  assert.deepEqual(receipts.receipts, [
    "1 test-import started",
    "1 test-import threw",
    "2 test-import started",
    "2 test-import returned",
    "3 test-invocation test_healthy",
    "3 test-result test_healthy returned",
    "4 test-invocation test_second",
    "4 test-result test_second returned",
    "5 test-import started",
    "5 test-import returned",
    "6 test-invocation test_skips",
    "6 test-result test_skips skipped",
    "7 test-import started",
    "7 test-import returned",
    "8 test-invocation test_throws",
    "8 test-result test_throws threw",
    "9 test-invocation test_throws_then_returns",
    "9 test-result test_throws_then_returns returned",
  ]);

  const closing = (code: string) => (): number => {
    throw Object.assign(new Error(`read ${code}`), { code });
  };
  for (const closed of [() => 0, closing("ECONNRESET")])
    assert.deepEqual((await serve(["test_skips"], closed)).reports(), [
      ["test_skips skipped"],
    ]);
  await assert.rejects(serve(["test_skips"], closing("EIO")), {
    code: "EIO",
  });
}

import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";

import type { UnitWorkerPool } from "../../../../utils/src/internal/UnitWorkerPool";
import { createUnitRefusals } from "../../../../utils/src/internal/createUnitRefusals";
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
 *    it returned, and read them in the next.
 * 4. Let a refused case wait without end, and require its failure and no later
 *    run.
 * 5. Let a case leave a deed for after its report, while the next case runs and
 *    after the last one, and require the worker's failure under its name.
 * 6. End the pipe as POSIX and as Windows do, and fail it in another way.
 *
 * @evidence contracts/testing.md#behavioral-verification The real loop imports authored files and runs their exports; the case supplies the pipe, the process state and the trace, and reads what arrives there. A real record of refusals, of the case's own, tells whose each deed is.
 * @evidence contracts/testing.md#independent-expectations Literal lists fix each file's results and receipts. Node documents a closed pipe as a read of zero bytes, and Windows reports it as EOF or ECONNRESET.
 * @evidence contracts/testing.md#distinguishing-cases Four files that cannot run, a swallowed refusal, one in the turn after the import or the case that must not reach the next case, one after the case was reported, one the case waits on, a thrown error with a cause, a left exit code, a skip and a file with a second test each differ from a plain return. An import of 1,500 ms is named and one of 499 ms is not. Values added, removed, changed and set after the return must all be restored.
 * @evidence contracts/testing.md#execution-ownership An in-process unit; TestProject owns the files. Scheduling and the ends of a worker belong to test_unit_worker_pool_settles_every_case_once.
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
export const test_second = () => { host.ran.push("second"); return true; };`,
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
    test_waits: `export const test_waits = () => {
  host.start("a server");
  return new Promise(() => {});
};
export const test_waits_then_returns = () => host.ran.push("after_wait");`,
    test_leaves: `export const test_leaves = () => {
  host.left = new Promise((resolve) => {
    setImmediate(() => setImmediate(() => { host.start("a leftover"); resolve(); }));
  });
};
export const test_leaves_then_waits = async () => {
  await host.left;
  host.ran.push("after_left");
};`,
    test_leaves_last: `export const test_leaves_last = () => {
  host.left = new Promise((resolve) => {
    setImmediate(() => setImmediate(() => {
      for (let count = 0; count < 2; ++count) host.start("the last");
      resolve();
    }));
  });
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

  const serve = async (
    names: string[],
    end: () => number,
  ): Promise<{
    ran: string[];
    entered: string[];
    printed: string[];
    receipts: string[];
    reports: UnitWorkerPool.Report[];
    finished: boolean;
    state: { exitCode: number | undefined };
  }> => {
    const ran: string[] = [];
    const entered: string[] = [];
    const printed: string[] = [];
    const receipts: string[] = [];
    const { enter, refuse } = createUnitRefusals();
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
      // A product that swallows what the guard throws.
      start: (command: string) => {
        try {
          refuse(`start ${command}`);
        } catch {}
      },
      advance: (milliseconds: number) => void (clock += milliseconds),
    });
    let commands: Buffer = Buffer.from(
      names
        .map((name) => JSON.stringify({ file: path.join(root, `${name}.ts`) }))
        .map((line) => `${line}\n`)
        .join(""),
    );
    let written: Buffer = Buffer.alloc(0);
    let invocations = 0;
    const finished = await serveUnitCases({
      read: (buffer) => {
        if (!commands.length) return end();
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
      grace: () => new Promise((resolve) => setImmediate(resolve)),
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
      finished,
      state,
      reports: written
        .toString("utf8")
        .split("\n")
        .filter(Boolean)
        .map((line) => JSON.parse(line) as UnitWorkerPool.Report),
    };
  };

  const apart = ["test_leaves", "test_leaves_last", "test_waits"];
  const names = Object.keys(sources).filter((name) => !apart.includes(name));
  const all = await serve(names, () => 0);
  assert.equal(all.finished, true);
  assert.equal(all.state.exitCode, undefined);
  assert.deepEqual(
    all.reports.map((report) =>
      report.type === "entered"
        ? "entered"
        : report.results.map(({ name, status }) => `${name} ${status}`),
    ),
    [
      ["test_missing failed"],
      ["test_misnamed failed"],
      ["test_noncallable failed"],
      ["test_import_throws failed"],
      ["test_import_starts failed"],
      ["test_import_starts_late failed"],
      ["test_healthy returned", "test_second returned"],
      ["test_skips skipped"],
      ["test_throws failed", "test_throws_then_returns returned"],
      ["test_swallows failed"],
      ["test_swallows_late failed", "test_swallows_late_then_returns returned"],
      ["test_exit_code returned", "test_exit_code failed"],
      ["test_changes returned"],
      ["test_observes returned"],
    ].flatMap((results) => ["entered", results]),
  );
  assert.deepEqual(all.ran, [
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
    ["Test import failed", "The case tried to start go version"],
    ["Test import failed", "The case tried to start go list"],
    [`test_healthy took ${(1_500).toLocaleString()} ms to import`],
    ["Test failed: test_throws", "AUTHORED_FAILURE", "AUTHORED_CAUSE"],
    ["Test failed: test_swallows", "The case tried to start go env, start git"],
    ["Test failed: test_swallows_late", "The case tried to start go build"],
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
    "test_import_starts_late",
    "test_healthy",
    "test_healthy",
    "test_second",
    "test_skips",
  ]);

  // A refused case that waits for an answer fails, and nothing runs beside it.
  const waiting = await serve(["test_waits", "test_healthy"], () => 0);
  assert.equal(waiting.finished, false);
  assert.deepEqual(waiting.ran, []);
  assert.deepEqual(
    waiting.reports.map((report) =>
      report.type === "entered"
        ? "entered"
        : report.results.map(({ name, status }) => `${name} ${status}`),
    ),
    ["entered", ["test_waits failed"]],
  );
  assert.match(
    waiting.printed.join("\n"),
    /did not end after it tried to start a server/u,
  );

  // A deed that comes after its case was reported fails no other case. It fails
  // the worker, once and by name, also when nothing is served any more.
  const leaving = await serve(["test_leaves"], () => 0);
  assert.equal(leaving.finished, true);
  assert.deepEqual(leaving.ran, ["after_left"]);
  assert.deepEqual(
    leaving.reports.flatMap((report) =>
      report.type === "entered"
        ? []
        : report.results.map(({ name, status }) => `${name} ${status}`),
    ),
    ["test_leaves returned", "test_leaves_then_waits returned"],
  );
  assert.equal(leaving.state.exitCode, 1);
  assert.deepEqual(leaving.printed, [
    "test_leaves tried to start a leftover after it had ended",
  ]);
  const last = await serve(["test_leaves_last"], () => 0);
  assert.deepEqual([last.finished, last.state.exitCode], [true, undefined]);
  await shared.left;
  assert.equal(last.state.exitCode, 1);
  assert.deepEqual(last.printed, [
    "test_leaves_last tried to start the last after it had ended",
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
  assert.equal(
    (await serve(["test_skips"], closing("ECONNRESET"))).reports.length,
    2,
  );
  await assert.rejects(serve(["test_skips"], closing("EIO")), {
    code: "EIO",
  });
}

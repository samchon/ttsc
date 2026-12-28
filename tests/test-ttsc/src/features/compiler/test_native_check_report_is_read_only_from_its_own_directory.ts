import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { runNativeCheckWithObservations } from "../../../../../packages/ttsc/src/compiler/internal/runNativeCheckWithObservations";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that the report of a native host is taken only from the directory
 * made for it and only when each witness belongs to a named input.
 *
 * The report decides what a watch and a stored build reuse. One that another
 * writer left, or whose hash names no input, would prove files that the host
 * never read (samchon/ttsc#3660).
 *
 * 1. Let a host report its inputs and require them with their witnesses.
 * 2. Replace the directory, leave a second file in it, or put a folder in the
 *    place of the report, and require a check to fail and a build to keep its
 *    result without a proof.
 * 3. Leave no report, or have no place for one. Only a failed check may do without
 *    it.
 * 4. Damage one part of the report at a time.
 *
 * @evidence contracts/testing.md#behavioral-verification The production adapter makes the directory, reads the report and cleans up; the case only stands for the host that writes it.
 * @evidence contracts/testing.md#independent-expectations Hashes, places and the kept file are literals, and each damaged report states its refusal beside it.
 * @evidence contracts/testing.md#distinguishing-cases The undamaged report is accepted by both commands; a check throws where a build only loses its proof.
 * @evidence contracts/testing.md#execution-ownership In-process file operations below the temporary folder of the unit; no process starts.
 */
export function test_native_check_report_is_read_only_from_its_own_directory(): void {
  const project = TestProject.tmpdir("ttsc-check-report-");
  const input = path.join(project, "lint.config.json");
  const missing = path.join(project, "absent.json");
  const hash = "a".repeat(64);
  const report = {
    hostInputs: [input, missing],
    hostInputHashes: { [input]: hash, [missing]: null },
    hostInputRealpaths: { [input]: input, [missing]: null },
    graph: {
      edges: { "src/main.ts": [] },
      inputObservations: { "src/main.ts": { fileExists: true } },
    },
  };
  const passed: TtscBuildResult = {
    diagnostics: [],
    processCompletedNormally: true,
    status: 0,
    stderr: "",
    stdout: "",
  };
  /** The directory of the last run. */
  let directory = "";
  const run = (
    command: "build" | "check",
    text: string,
    meanwhile: () => void = () => {},
    { result = passed, root = project } = {},
  ): TtscBuildResult =>
    runNativeCheckWithObservations(
      { capabilities: { checkObservations: true, emitObservations: true } },
      ([flag]) => {
        const file = flag!.slice(flag!.indexOf("=") + 1);
        directory = path.dirname(file);
        fs.writeFileSync(file, text);
        meanwhile();
        return result;
      },
      command,
      root,
    );
  const ledger = new TestFailureLedger();

  // 1. The report as the host wrote it.
  for (const command of ["check", "build"] as const) {
    const read = run(command, JSON.stringify(report));
    assert.deepEqual(read.hostInputs, report.hostInputs);
    assert.deepEqual(read.hostInputHashes, report.hostInputHashes);
    assert.deepEqual(read.hostInputRealpaths, report.hostInputRealpaths);
    assert.equal(read.observationsComplete, undefined);
    assert.equal(fs.existsSync(directory), false);
  }

  // 2. Another writer. Nothing that it left may be removed.
  const replace = (): void => {
    fs.renameSync(directory, `${directory}-kept`);
    fs.mkdirSync(directory);
    fs.writeFileSync(
      path.join(directory, "observations.json"),
      JSON.stringify(report),
    );
  };
  const add = (): void =>
    fs.writeFileSync(path.join(directory, "other.txt"), "other");
  const drop = (): void => fs.rmSync(path.join(directory, "observations.json"));
  const occupy = (): void => {
    drop();
    fs.mkdirSync(path.join(directory, "observations.json"));
  };
  for (const [name, meanwhile, kept] of [
    ["a replaced directory", replace, "observations.json"],
    ["a second file", add, "other.txt"],
    ["a folder in the place of the report", occupy, "observations.json"],
  ] as const)
    for (const command of ["check", "build"] as const)
      ledger.row(`${name} after a ${command}`, () => {
        if (command === "check")
          assert.throws(
            () => run(command, JSON.stringify(report), meanwhile),
            /check observation artifact cleanup failed/,
          );
        else {
          const read = run(command, JSON.stringify(report), meanwhile);
          assert.equal(read.status, 0);
          assert.equal(read.hostInputs, undefined);
          assert.equal(read.observationsComplete, false);
        }
        assert.deepEqual(fs.readdirSync(directory), [kept]);
        fs.rmSync(directory, { recursive: true });
        fs.rmSync(`${directory}-kept`, { force: true, recursive: true });
      });

  // 3. No report, and no place for one.
  const failed = { ...passed, status: 2 };
  ledger.row("a passing check without a report", () => {
    assert.throws(() => run("check", "", drop), /metadata is unavailable/);
    assert.equal(fs.existsSync(directory), false);
  });
  for (const [name, command, result] of [
    ["a failed check without a report", "check", failed],
    ["a passing build without a report", "build", passed],
  ] as const)
    ledger.row(name, () => {
      assert.deepEqual(run(command, "", drop, { result }), {
        ...result,
        observationsComplete: false,
      });
      assert.equal(fs.existsSync(directory), false);
    });
  ledger.row("a project that is gone", () => {
    const root = path.join(project, "absent");
    assert.throws(() => run("check", "", undefined, { root }), {
      code: "ENOENT",
    });
    const plugin = { capabilities: { emitObservations: true } } as const;
    const given: (readonly string[])[] = [];
    const built = runNativeCheckWithObservations(
      plugin,
      (extra) => {
        given.push(extra);
        return passed;
      },
      "build",
      root,
    );
    assert.deepEqual(built, { ...passed, observationsComplete: false });
    assert.deepEqual(given, [[]], "the build runs without a report");
  });

  // 4. One damaged part at a time.
  const respelled = path.join(project, "folder") + path.sep + "..";
  const damaged: [string, Record<string, unknown>, RegExp][] = [
    [
      "a hash of an unnamed input",
      { hostInputHashes: { [path.join(project, "unnamed.json")]: hash } },
      /declared native input/,
    ],
    [
      "a relative witness key",
      { hostInputHashes: { "lint.config.json": hash } },
      /declared native input/,
    ],
    [
      "a short hash",
      { hostInputHashes: { [input]: "a" } },
      /invalid input witness/,
    ],
    [
      "a relative place",
      { hostInputRealpaths: { [input]: "lint.config.json" } },
      /invalid input witness/,
    ],
    [
      "two hashes of one input",
      {
        hostInputHashes: {
          [input]: hash,
          [`${respelled}${path.sep}lint.config.json`]: "b".repeat(64),
        },
      },
      /conflicting native input/,
    ],
    ["no hashes", { hostInputHashes: undefined }, /input witness record/],
    ["no inputs", { hostInputs: undefined }, /input list/],
    ["a relative input", { hostInputs: ["lint.config.json"] }, /absolute/],
    [
      "a claim to be complete",
      { observationsComplete: true },
      /completeness must be absent or false/,
    ],
  ];
  for (const [name, change, reason] of damaged)
    ledger.row(name, () => {
      const text = JSON.stringify({ ...report, ...change });
      assert.throws(
        () => run("check", text),
        (error: Error) => {
          assert.match(error.message, /invalid check observation metadata/);
          const [, cause] = (error.cause as AggregateError).errors;
          assert.match((cause as Error).message, reason);
          return true;
        },
      );
      assert.equal(fs.existsSync(directory), false);
      const built = run("build", text);
      assert.equal(built.status, 0);
      assert.equal(built.hostInputs, undefined);
      assert.equal(built.observationsComplete, false);
      assert.equal(fs.existsSync(directory), false);
    });
  ledger.throwIfFailed("A foreign or damaged report was accepted");
}

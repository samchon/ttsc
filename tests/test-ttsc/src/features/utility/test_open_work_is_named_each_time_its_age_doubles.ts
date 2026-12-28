import assert from "node:assert/strict";

import { OpenWork } from "../../../../utils/src/OpenWork";

/**
 * Verifies a hang names itself in the log, and work that settles does not.
 *
 * A boundary cell once waited half an hour, and its log told neither the case
 * nor the command.
 *
 * 1. Open a case, and a command half a minute later. Nothing is named before two
 *    minutes of its own age, and then once each time that age has doubled.
 * 2. End the command before its next line. Only the case is named again.
 * 3. Ask once after a long pause. The late line tells the true age.
 * 4. Name commands with and without arguments and a folder, and shorten a script.
 * 5. Record work where no thread was started, as every unit case does.
 *
 * @evidence contracts/testing.md#behavioral-verification The class of the reporting thread receives the messages and decides the lines.
 * @evidence contracts/testing.md#independent-expectations The ages and the lines are written out by hand.
 * @evidence contracts/testing.md#distinguishing-cases Open and ended work, work of two ages, an early and a late question, and each form of a command are told apart.
 * @evidence contracts/testing.md#execution-ownership The case supplies the time, so no thread, timer or process starts.
 */
export function test_open_work_is_named_each_time_its_age_doubles(): void {
  const minutes = (count: number): number => count * 60_000;
  const log = new OpenWork.Log();

  // 1.
  log.accept({ id: 1, label: "case watch" }, 0);
  log.accept({ id: 2, label: "net use" }, minutes(0.5));
  assert.deepEqual(log.lines(minutes(1.9)), []);
  assert.deepEqual(log.lines(minutes(2)), [
    "Still open after 2 min: case watch",
  ]);
  assert.deepEqual(log.lines(minutes(2.5)), [
    "Still open after 2 min: net use",
  ]);
  assert.deepEqual(log.lines(minutes(3.9)), []);
  assert.deepEqual(log.lines(minutes(4)), [
    "Still open after 4 min: case watch",
  ]);

  // 2.
  log.accept({ id: 2 }, minutes(4.2));
  assert.deepEqual(log.lines(minutes(7.9)), []);

  // 3.
  assert.deepEqual(log.lines(minutes(11)), [
    "Still open after 11 min: case watch",
  ]);
  assert.deepEqual(log.lines(minutes(21.9)), []);
  assert.deepEqual(log.lines(minutes(22)), [
    "Still open after 22 min: case watch",
  ]);

  // 4.
  assert.equal(
    OpenWork.command(["net", ["use", "Z:"], { cwd: "/work" }]),
    "net use Z: (in /work)",
  );
  assert.equal(OpenWork.command(["go version"]), "go version");
  assert.equal(
    OpenWork.command(["go version", { cwd: "/work" }]),
    "go version (in /work)",
  );
  assert.equal(OpenWork.command(["node", ["-e", "a;\n  b;"]]), "node -e a; b;");
  const long = OpenWork.command(["node", ["-e", "x".repeat(1_000)]]);
  assert.ok(long.startsWith("node -e xxx") && long.endsWith("x..."));
  assert.equal(long.length, 403);

  // 5.
  assert.equal(OpenWork.begin("nobody listens")(), undefined);
}

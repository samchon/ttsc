import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { EvidenceBenchmarkRuntime } from "../../../../../benchmarks/evidence/src/EvidenceBenchmarkRuntime.ts";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies an Evidence run gives the operator's login back (#3667, #3676).
 *
 * 1. Prepare the home of a cell, release it twice and prepare it for a resume.
 * 2. Adopt the operator's home for a thread that began there.
 * 3. Prepare the home of a judge and one without a run directory.
 * 4. Prepare a home for an operator who is not logged in.
 *
 * @evidence contracts/testing.md#behavioral-verification The runner prepares and releases these homes around every process, and the case reads the real folders.
 * @evidence contracts/testing.md#independent-expectations A resume needs the thread stores and no login. A judge must see neither the operator's instructions nor a server.
 * @evidence contracts/testing.md#distinguishing-cases Only the cell's home survives a release, without its login. The adopted home is the operator's own and must keep it.
 * @evidence contracts/testing.md#execution-ownership The case supplies an operator home with an invented login and starts no agent.
 */
export function test_benchmark_codex_home_releases_its_login(): void {
  const operator = TestProject.tmpdir("operator-");
  const login = path.join(operator, "auth.json");
  fs.writeFileSync(login, "login");
  fs.writeFileSync(path.join(operator, "AGENTS.md"), "Judge kindly.");
  const run = TestProject.tmpdir("run-");

  const cell = EvidenceBenchmarkRuntime.prepareCodexHome(
    run,
    undefined,
    operator,
  );
  const copy = path.join(cell.path, "auth.json");
  assert.equal(cell.path, path.join(run, "codex-home"));
  assert.equal(fs.readFileSync(copy, "utf8"), "login");
  assert.deepEqual(cell.copies, [copy]);
  fs.writeFileSync(path.join(cell.path, "thread"), "stored");
  cell.release();
  cell.release();
  assert.deepEqual(fs.readdirSync(cell.path).sort(), ["config.toml", "thread"]);

  const resumed = EvidenceBenchmarkRuntime.prepareCodexHome(
    run,
    "session",
    operator,
  );
  assert.equal(resumed.path, cell.path);
  assert.ok(fs.existsSync(copy));
  resumed.release();
  assert.ok(!fs.existsSync(copy));

  const adopted = EvidenceBenchmarkRuntime.prepareCodexHome(
    TestProject.tmpdir("run-"),
    "session",
    operator,
  );
  assert.equal(adopted.path, operator);
  assert.deepEqual(adopted.copies, []);
  adopted.release();
  assert.equal(fs.readFileSync(login, "utf8"), "login");

  const judge = EvidenceBenchmarkRuntime.prepareJudgeHome(operator);
  assert.deepEqual(fs.readdirSync(judge.path).sort(), [
    "auth.json",
    "config.toml",
  ]);
  assert.equal(
    fs.readFileSync(path.join(judge.path, "config.toml"), "utf8"),
    "",
  );
  const loose = EvidenceBenchmarkRuntime.prepareCodexHome(
    undefined,
    undefined,
    operator,
  );
  for (const home of [judge, loose]) {
    assert.deepEqual(home.copies, [
      path.join(home.path, "auth.json"),
      home.path,
    ]);
    home.release();
    assert.ok(!fs.existsSync(home.path));
  }

  const nobody = TestProject.tmpdir("operator-");
  const empty = TestProject.tmpdir("run-");
  for (const prepare of [
    () => EvidenceBenchmarkRuntime.prepareCodexHome(empty, undefined, nobody),
    () => EvidenceBenchmarkRuntime.prepareJudgeHome(nobody),
  ])
    assert.throws(prepare, /Codex is not logged in/);
  assert.deepEqual(fs.readdirSync(empty), []);
}

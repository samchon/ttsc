import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";

import { TtscBenchmarkGraphAgentRoot } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphAgentRoot.ts";
import { TestProject } from "../../../../utils/src/TestProject";
import { expireTimer } from "../../../../utils/src/internal/expireTimer";

/**
 * Verifies no login copy outlives a graph harness (#3667).
 *
 * 1. Copy every login file into the homes of one running and one ended agent.
 * 2. End the harness by its own close, a process exit and each signal.
 * 3. Check the directory, the agents, the exit code and the operator's files.
 * 4. Let an agent run past its limit.
 *
 * @evidence contracts/testing.md#behavioral-verification The harness registers on the host it receives, and the case reads the real directory after each way out.
 * @evidence contracts/testing.md#independent-expectations The operator trusted one run with the login, so nothing of it may remain. A shell expects 128 plus the number of the signal.
 * @evidence contracts/testing.md#distinguishing-cases A signal without a listener ends Node without an exit event. An agent that still runs could write the login again, so it must end while the copies exist.
 * @evidence contracts/testing.md#execution-ownership The case supplies the process events and ends the agent's timer. It starts and signals no process.
 */
export async function test_benchmark_agent_root_removes_every_login_copy(): Promise<void> {
  const operator = TestProject.tmpdir("operator-");
  const files = [
    "auth.json",
    ".claude.json",
    ".claude/.credentials.json",
  ] as const;
  fs.mkdirSync(path.join(operator, ".claude"));
  for (const file of files) fs.writeFileSync(path.join(operator, file), file);

  for (const [event, code] of [
    ["close", undefined],
    ["exit", undefined],
    ["SIGHUP", 129],
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const) {
    const events = new EventEmitter();
    const codes: number[] = [];
    const ended: [number, boolean][] = [];
    const directory = TestProject.tmpdir("agents-");
    const root = new TtscBenchmarkGraphAgentRoot("claude", {
      directory,
      pid: 41,
      once: (name, listener) => void events.once(name, listener),
      off: (name, listener) => void events.off(name, listener),
      exit: (value) => {
        codes.push(value);
        events.emit("exit");
      },
      runs: () => true,
      end: (pid) =>
        void ended.push([pid, fs.existsSync(path.join(running, files[0]))]),
    });
    const running = root.createHome("graph-1");
    const finished = root.createHome("graph-2");
    for (const file of files) {
      root.copyCredential(running, operator, file);
      root.copyCredential(finished, operator, file);
      assert.equal(fs.readFileSync(path.join(running, file), "utf8"), file);
    }
    const agents = [51, 52].map((pid) =>
      Object.assign(new EventEmitter(), { pid }),
    );
    for (const agent of agents) root.track(agent);
    agents[1]!.emit("close");
    root.removeHome(finished);
    assert.deepEqual(
      [fs.existsSync(running), fs.existsSync(finished)],
      [true, false],
    );

    if (event === "close") root.close();
    else events.emit(event);
    assert.deepEqual(fs.readdirSync(directory), [], event);
    assert.deepEqual(ended, [[51, true]], event);
    assert.deepEqual(codes, code === undefined ? [] : [code], event);
    assert.deepEqual(events.eventNames(), [], event);
  }

  const late: number[] = [];
  const root = new TtscBenchmarkGraphAgentRoot("claude", {
    directory: TestProject.tmpdir("agents-"),
    pid: 41,
    once: () => {},
    off: () => {},
    exit: () => {},
    runs: () => true,
    end: (pid) => void late.push(pid),
  });
  const agent = Object.assign(new EventEmitter(), { pid: 53 });
  root.track(agent, 60_000);
  await expireTimer(60_000);
  assert.deepEqual(late, [53]);
  agent.emit("close");
  root.close();
  assert.deepEqual(late, [53]);

  for (const file of files)
    assert.equal(fs.readFileSync(path.join(operator, file), "utf8"), file);
}

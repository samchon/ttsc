import assert from "node:assert/strict";
import type { ChildProcess } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";

import { TtscBenchmarkGraphAgentRoot } from "../../../../../benchmarks/graph/src/TtscBenchmarkGraphAgentRoot.ts";
import { StartedChild } from "../../../../../packages/ttsc/src/system/process/StartedChild";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { expireAllTimers } from "../../../../utils/src/internal/expireAllTimers";
import { expireTimer } from "../../../../utils/src/internal/expireTimer";
import { AuthoredHostProcess } from "../../internal/AuthoredHostProcess";
import { RefusedHostProcess } from "../../internal/RefusedHostProcess";

/**
 * Verifies no login copy outlives a graph harness (#3667), whatever its agents
 * do and whatever the system refuses (#3904).
 *
 * 1. End a harness by its own close, a process exit and each signal, while one of
 *    its two agents runs. Both homes hold every login file.
 * 2. Let an agent pass its limit. Its kill ends it, is refused, or does not end
 *    it before the grace period.
 * 3. Start an agent that ends before it reads its input, one that ends before its
 *    delayed input, one that gets this input, and one that the system refuses.
 *
 * @evidence contracts/testing.md#behavioral-verification The harness runs its agents through this root. The case reads the real directory after each way out and the result that a run returns.
 * @evidence contracts/testing.md#independent-expectations The operator trusted one run with the login, so nothing of it may remain. A shell expects 128 plus the number of the signal. The case authors each end of an agent and each refusal, so it knows the one answer.
 * @evidence contracts/testing.md#distinguishing-cases A signal without a listener ends Node without an exit event. An agent that still runs could write the login again, so it must end while the copies exist. A refusal that is thrown at the limit loses the output, and one that is thrown before the removal keeps the login.
 * @evidence contracts/testing.md#execution-ownership The case supplies the process events and the agents, and ends their periods itself. It starts and signals no process.
 */
export async function test_benchmark_agent_root_removes_every_login_copy(): Promise<void> {
  const operator = TestProject.tmpdir("operator-");
  for (const file of LOGINS) {
    fs.mkdirSync(path.dirname(path.join(operator, file)), { recursive: true });
    fs.writeFileSync(path.join(operator, file), file);
  }
  const failures = new TestFailureLedger();
  for (const [event, code] of [
    ["close", undefined],
    ["exit", undefined],
    ["SIGHUP", 129],
    ["SIGINT", 130],
    ["SIGTERM", 143],
  ] as const)
    await failures.rowAsync(`1. ${event}`, () => ends(operator, event, code));

  const refused = new Error("EPERM");
  for (const [name, refusal, survives] of [
    ["ended by its kill", undefined, false],
    ["ended after a refusal", refused, false],
    ["still running", undefined, true],
    ["still running after a refusal", refused, true],
  ] as const)
    await failures.rowAsync(`2. ${name}`, () =>
      passes(operator, refusal, survives),
    );

  await failures.rowAsync("3. a broken input", () => breaks(operator));
  await failures.rowAsync("3. a delayed input", () => delays(operator));
  await failures.rowAsync("3. a refused start", () => refuses(operator));

  for (const file of LOGINS)
    failures.row(`the operator's ${file}`, () =>
      assert.equal(fs.readFileSync(path.join(operator, file), "utf8"), file),
    );
  failures.throwIfFailed("a login copy stayed, or the end of an agent was lost");
}

async function ends(
  operator: string,
  event: string,
  code: number | undefined,
): Promise<void> {
  const scene = open(operator);
  const running = scene.root.run("deaf", [], {});
  const finished = scene.home("finished");
  assert.deepEqual(await scene.root.run("quick", [], {}), {
    stdout: "",
    stderr: "",
    status: 0,
    signal: null,
  });
  scene.root.removeHome(finished);
  assert.deepEqual(
    [fs.existsSync(scene.login), fs.existsSync(finished)],
    [true, false],
  );

  if (event === "close") scene.root.close();
  else scene.events.emit(event);
  assert.deepEqual(fs.readdirSync(scene.directory), []);
  assert.deepEqual(scene.ended, [[scene.hosts[0]!.pid, true]]);
  assert.deepEqual(scene.codes, code === undefined ? [] : [code]);
  assert.deepEqual(scene.events.eventNames(), []);
  assert.equal((await running).signal, "SIGKILL");
}

async function passes(
  operator: string,
  refusal: Error | undefined,
  survives: boolean,
): Promise<void> {
  const scene = open(operator, 60_000, refusal);
  const run = scene.root.run(survives ? "immortal" : "deaf", [], {});
  const [agent] = scene.hosts;
  agent!.stdout.write("so far");
  await expireTimer(60_000);
  if (survives) await expireTimer(10_000);
  assert.deepEqual(await run, {
    stdout: "so far",
    stderr: "",
    status: null,
    signal: survives ? null : "SIGKILL",
  });
  assert.deepEqual(expireAllTimers(), []);
  assert.deepEqual(scene.ended, [[agent!.pid, true]]);

  if (refusal === undefined) scene.root.close();
  else
    assert.throws(
      () => scene.root.close(),
      (error) => error === refusal,
    );
  assert.deepEqual(fs.readdirSync(scene.directory), []);
  assert.equal(scene.ended.length, survives ? 2 : 1);
}

async function breaks(operator: string): Promise<void> {
  const scene = open(operator);
  const result = await scene.root.run("hasty", [], { input: "a question\n" });
  assert.deepEqual([result.error, result.status], [undefined, 0]);
  scene.root.close();
  assert.deepEqual(scene.ended, []);
}

async function delays(operator: string): Promise<void> {
  const scene = open(operator);
  const options = { input: "a question\n", inputDelayMs: 5_000 };
  const early = scene.root.run("quick", [], options);
  scene.hosts[0]!.exit(3);
  assert.equal((await early).status, 3);
  assert.deepEqual(expireAllTimers(), [], "the input outlived its agent");

  const patient = scene.root.run("quick", [], options);
  assert.deepEqual(scene.lines, []);
  await expireTimer(5_000);
  assert.equal((await patient).status, 0);
  assert.deepEqual(scene.lines, ["a question"]);
  scene.root.close();
}

async function refuses(operator: string): Promise<void> {
  const scene = open(operator, 60_000);
  const { error } = await scene.root.run("missing", [], {});
  assert.equal(error, MISSING);
  assert.deepEqual(expireAllTimers(), []);
  scene.root.close();
  assert.deepEqual(scene.ended, []);
}

/**
 * A harness with the home of one agent, whose system ends an agent by a signal
 * and may answer a refusal beside it.
 */
function open(operator: string, limitMs: number = 0, refusal?: Error) {
  const events = new EventEmitter();
  const directory = TestProject.tmpdir("agents-");
  const codes: number[] = [];
  const lines: string[] = [];
  const hosts: AuthoredHostProcess[] = [];
  /** The agents that were ended, and whether the login existed then. */
  const ended: [number | undefined, boolean][] = [];
  const programs: Record<string, AuthoredHostProcess.IProgram> = {
    deaf: { deaf: true },
    hasty: {
      refuse: () => Object.assign(new Error("EPIPE"), { code: "EPIPE" }),
    },
    immortal: { deaf: true, ignores: ["SIGKILL"] },
    quick: { line: (line) => void lines.push(line) },
  };
  const root = new TtscBenchmarkGraphAgentRoot("claude", limitMs, {
    directory,
    pid: 41,
    once: (name, listener) => void events.once(name, listener),
    off: (name, listener) => void events.off(name, listener),
    exit: (value) => {
      codes.push(value);
      events.emit("exit");
    },
    runs: () => true,
    start: (binary, args, options) =>
      StartedChild.start(() => {
        if (binary === "missing")
          return new RefusedHostProcess(MISSING, true).child;
        const host = new AuthoredHostProcess(programs[binary]!, {
          args,
          binary,
          options,
        });
        hosts.push(host);
        return host as unknown as ChildProcess;
      }),
    end: (agent) => {
      ended.push([agent.pid, fs.existsSync(login)]);
      agent.signal("SIGKILL");
      return refusal;
    },
  });
  const home = (name: string): string => {
    const created = root.createHome(name);
    for (const file of LOGINS) {
      root.copyCredential(created, operator, file);
      assert.equal(fs.readFileSync(path.join(created, file), "utf8"), file);
    }
    return created;
  };
  const login = path.join(home("running"), LOGINS[0]);
  return { codes, directory, ended, events, home, hosts, lines, login, root };
}

const LOGINS = [
  "auth.json",
  ".claude.json",
  ".claude/.credentials.json",
] as const;

const MISSING = Object.assign(new Error("spawn claude ENOENT"), {
  code: "ENOENT",
  errno: -2,
  syscall: "spawn claude",
});

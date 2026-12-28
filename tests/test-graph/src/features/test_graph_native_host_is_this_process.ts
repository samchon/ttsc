import assert from "node:assert/strict";
import type { spawn, spawnSync } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  CapabilityPluginResolver,
  resolveCapabilityPluginResolution,
} from "ttsc";

import { GraphHost } from "../../../../packages/graph/src/internal/GraphHost";
import { GraphProcessTrace } from "../../../../packages/graph/src/internal/GraphProcessTrace";
import { TestProject } from "../../../utils/src/TestProject";
import { expireTimer } from "../../../utils/src/internal/expireTimer";
import { SuppliedChild } from "./internal/suppliedGraphHost";

/**
 * Verifies the graph's own host is the process it runs in, and changes nothing
 * of what that process is asked for or answers.
 *
 * Every other case supplies its host, so a fault of this thin adapter, such as
 * a timer that cannot be withdrawn, would reach only installed programs.
 *
 * 1. Compare what the host states with Node's own values and the package's files.
 * 2. Schedule two tasks, withdraw one and end the period of the other. Ask for the
 *    temporary directory of a project beside the system's own, and of one that
 *    holds it.
 * 3. Put the host over a supplied process: start programs that run, end, fail late
 *    and cannot start, leave a task for the exit, write to each stream, record
 *    a status and exit.
 * 4. Repeat every start without an observer, with one, and with one that cannot
 *    write. Observe a start whose event exceeds the limit of one event, and
 *    start nothing over the process's own edge.
 *
 * @evidence contracts/testing.md#behavioral-verification The production host and its process observer run over a supplied edge, down to the two calls that start a program.
 * @evidence contracts/testing.md#independent-expectations Node's process object, the page in the package's source, the timer order and the supplied objects themselves state each expected value.
 * @evidence contracts/testing.md#distinguishing-cases A withdrawn task was scheduled before the one that runs, so it would run in its place. A start that throws, a child that reports an error, one a signal ends and one that exits each reach the caller unchanged, whatever the observer does.
 * @evidence contracts/testing.md#execution-ownership Runs in the test process, whose own listeners, status and streams stay untouched. No program is started, and the observer writes below a temporary directory.
 */
export async function test_graph_native_host_is_this_process(): Promise<void> {
  const native = GraphHost.NATIVE;
  assert.equal(native.env, process.env);
  assert.equal(native.platform, process.platform);
  assert.equal(native.arch, process.arch);
  assert.equal(native.stdin, process.stdin);
  assert.equal(native.stdout, process.stdout);
  assert.ok(fs.existsSync(path.join(native.viewer, "index.html")));
  assert.equal(native.discover, resolveCapabilityPluginResolution);
  // Node refuses a program without a name before it starts one.
  assert.throws(() => native.spawn("", [], {}), {
    code: "ERR_INVALID_ARG_VALUE",
  });
  const [first, second] = [native.resolver(), native.resolver()];
  assert.ok(first instanceof CapabilityPluginResolver);
  assert.notEqual(first, second);
  await Promise.all([first.close(), second.close()]);

  const ran: string[] = [];
  const withdraw = native.schedule(() => ran.push("withdrawn"), 5);
  native.schedule(() => ran.push("due"), 5);
  withdraw();
  await expireTimer(5);
  assert.deepEqual(ran, ["due"]);

  const project = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-graph-native-host-"),
  );
  fs.mkdirSync(path.join(project, ".git"));
  const outside = (root: string, directory: string) => {
    assert.ok(fs.statSync(directory).isDirectory());
    // Another drive of Windows has no relative path.
    const relative = path.relative(root, directory);
    assert.ok(relative.startsWith("..") || path.isAbsolute(relative), relative);
  };
  outside(project, native.temporary(project));
  // A project that holds the system's own temporary directory gets another one,
  // or is told that the system has none.
  const holder = fs.realpathSync.native(os.tmpdir());
  let elsewhere: string | undefined;
  try {
    elsewhere = native.temporary(holder);
  } catch (error) {
    assert.match(String(error), /no existing system temporary directory/u);
  }
  if (elsewhere !== undefined) outside(holder, elsewhere);

  const traces = path.join(project, "traces");
  fs.mkdirSync(traces);
  try {
    for (const root of [undefined, traces, path.join(project, "missing")])
      forwardsEverything(root);
    const events = fs
      .readdirSync(traces)
      .flatMap((file) =>
        fs.readFileSync(path.join(traces, file), "utf8").trim().split("\n"),
      )
      .map((line) => JSON.parse(line).event);
    assert.deepEqual(events, [
      ...["process-attempt", "process-start", "process-exit", "process-close"],
      ...["process-attempt", "process-error", "process-close"],
      ...["process-attempt", "process-result"],
      ...["process-attempt", "process-result"],
      ...["process-attempt", "process-result"],
      ...["process-attempt", "process-result"],
    ]);

    // An event of more than 64 MiB is left out and noted, and the program runs.
    const excess = path.join(project, "excess");
    fs.mkdirSync(excess);
    const result = { pid: 7, status: 0, signal: null };
    const { spawnSync: observed } = GraphProcessTrace.over({
      spawn: undefined!,
      spawnSync: (() => result) as unknown as typeof spawnSync,
      root: () => excess,
    });
    assert.equal(observed("producer", ["a".repeat(64 * 1024 * 1024)]), result);
    const [kept, noted, ...others] = fs.readdirSync(excess).sort();
    assert.deepEqual([noted, others], [`${kept}.integrity`, []]);
    assert.deepEqual(
      fs
        .readFileSync(path.join(excess, kept!), "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line).event),
      ["process-result"],
    );
  } finally {
    fs.rmSync(project, { recursive: true, force: true });
  }
}

/** Drive one host over a supplied process, observed below a root or not. */
function forwardsEverything(root: string | undefined): void {
  const asked: unknown[][] = [];
  const said: string[] = [];
  const stream = (name: string) => ({
    write: (text: string) => said.push(`${name}: ${text}`),
  });
  const owner = Object.assign(new EventEmitter(), {
    env: { SUPPLIED: "yes" },
    platform: "aix",
    arch: "mips",
    stdin: stream("stdin"),
    stdout: stream("stdout"),
    stderr: stream("stderr"),
    exitCode: undefined as number | undefined,
    exit: (code: number) => said.push(`exit: ${code}`),
  });
  let answer: () => unknown = () => undefined;
  const start = (...args: unknown[]) => {
    asked.push(args);
    return answer();
  };
  const observed = GraphProcessTrace.over({
    spawn: start as unknown as typeof spawn,
    spawnSync: start as unknown as typeof spawnSync,
    root: () => root,
  });
  const host = GraphHost.over({
    process: owner as unknown as GraphHost.IEdge["process"],
    ...observed,
  });
  assert.equal(host.env, owner.env);
  assert.equal(host.platform, "aix");
  assert.equal(host.arch, "mips");
  assert.equal(host.stdin, owner.stdin);
  assert.equal(host.stdout, owner.stdout);

  const args = ["serve", "--cwd", "/a b"];
  const options = { cwd: "/project", windowsHide: true };
  const refused = Object.assign(new Error("spawn EPERM"), { code: "EPERM" });

  // A program that runs and is ended by a signal.
  const child = new SuppliedChild();
  answer = () => child;
  assert.equal(host.spawn("producer", args, options), child);
  const ends: unknown[] = [];
  child.on("close", (...end: unknown[]) => ends.push(end));
  child.emit("spawn");
  child.close(null, "SIGKILL");
  assert.deepEqual(ends, [[null, "SIGKILL"]]);

  // One the system refuses after the call. The error stays the caller's: without
  // a listener of its own it must not vanish.
  const missing = new SuppliedChild();
  answer = () => missing;
  assert.equal(host.spawn("producer", args, options), missing);
  assert.throws(
    () => missing.emit("error", refused),
    (error) => error === refused,
  );
  missing.emit("close", -2, null);

  // One the system refuses at once, and one that runs to its end.
  const refuse = () => {
    throw refused;
  };
  answer = refuse;
  const same = (error: unknown) => error === refused;
  assert.throws(() => host.spawn("producer", args, options), same);
  assert.throws(() => host.spawnSync("producer", args, options), same);
  for (const result of [
    { pid: 7, status: 3, signal: null, stdout: "out" },
    { pid: 0, status: null, signal: null, stdout: null, error: refused },
  ]) {
    answer = () => result;
    assert.equal(host.spawnSync("producer", args, options), result);
  }
  assert.equal(asked.length, 6);
  for (const [binary, passed, given] of asked) {
    assert.equal(binary, "producer");
    assert.deepEqual(passed, args);
    assert.equal(given, options);
  }

  host.atExit(() => said.push("left"));
  assert.deepEqual(said, []);
  owner.emit("exit", 0);
  owner.emit("exit", 0);
  host.write("stdout", "answer");
  host.write("stderr", "reason");
  host.complete(3);
  assert.equal(owner.exitCode, 3);
  host.exit(4);
  assert.deepEqual(said, [
    "left",
    "stdout: answer",
    "stderr: reason",
    "exit: 4",
  ]);
}

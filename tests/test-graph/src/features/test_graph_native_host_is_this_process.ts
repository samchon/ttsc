import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import {
  CapabilityPluginResolver,
  resolveCapabilityPluginResolution,
} from "ttsc";

import { GraphHost } from "../../../../packages/graph/src/internal/GraphHost";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies the graph's own host is the process it runs in.
 *
 * Every other case supplies its host, so a fault of this thin adapter, such as a
 * timer that cannot be withdrawn, would reach only installed programs.
 *
 * 1. Compare what the host states with Node's own values and the package's files.
 * 2. Schedule two tasks, withdraw one and wait for the other. Leave one for the
 *    exit, and run the listener Node was given.
 * 3. Record a status and ask for a project's temporary directory.
 *
 * @evidence contracts/testing.md#behavioral-verification The production host object is asked for each member that needs no other program.
 * @evidence contracts/testing.md#independent-expectations Node's process object, the page in the package's source and the timer order state each expected value.
 * @evidence contracts/testing.md#distinguishing-cases A withdrawn task is due before the one that runs, and the temporary directory is judged against the project that holds a repository marker.
 * @evidence contracts/testing.md#execution-ownership Runs in the test process, whose exit status is restored at once. Starting programs is left to the hosts' callers, which are tested over supplied ones.
 */
export async function test_graph_native_host_is_this_process(): Promise<void> {
  const host = GraphHost.NATIVE;
  assert.equal(host.env, process.env);
  assert.equal(host.platform, process.platform);
  assert.equal(host.arch, process.arch);
  assert.equal(host.stdin, process.stdin);
  assert.equal(host.stdout, process.stdout);
  assert.ok(fs.existsSync(path.join(host.viewer, "index.html")));
  assert.equal(host.discover, resolveCapabilityPluginResolution);
  const [first, second] = [host.resolver(), host.resolver()];
  assert.ok(first instanceof CapabilityPluginResolver);
  assert.notEqual(first, second);
  await Promise.all([first.close(), second.close()]);

  const ran: string[] = [];
  const withdraw = host.schedule(() => ran.push("withdrawn"), 1);
  withdraw();
  await new Promise<void>((resolve) => {
    host.schedule(() => {
      ran.push("due");
      resolve();
    }, 5);
  });
  assert.deepEqual(ran, ["due"]);

  // The listener is taken back out, so the end of the test process is its own.
  const listeners = process.listeners("exit");
  host.atExit(() => ran.push("left"));
  const added = process
    .listeners("exit")
    .filter((listener) => !listeners.includes(listener));
  assert.equal(added.length, 1);
  process.off("exit", added[0]!);
  added[0]!(0);
  assert.deepEqual(ran, ["due", "left"]);

  const status = process.exitCode;
  try {
    host.complete(3);
    assert.equal(process.exitCode, 3);
  } finally {
    process.exitCode = status;
  }

  const project = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-graph-native-host-"),
  );
  fs.mkdirSync(path.join(project, ".git"));
  const temporary = host.temporary(project);
  assert.ok(fs.statSync(temporary).isDirectory());
  // Another drive of Windows has no relative path.
  const relative = path.relative(project, temporary);
  assert.ok(relative.startsWith("..") || path.isAbsolute(relative), relative);
}

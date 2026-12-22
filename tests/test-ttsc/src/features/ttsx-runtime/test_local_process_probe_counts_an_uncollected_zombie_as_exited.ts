import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import { createInterface } from "node:readline";

import { ProcessIdentity } from "../../../../../packages/ttsc/src/internal/ProcessIdentity";
import { probeLocalProcess } from "../../../../../packages/ttsc/src/internal/probeLocalProcess";
import { PluginBuildLockOwner } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildLockOwner";

/**
 * Verifies the owner-liveness probes count an exited process its parent never
 * collected as gone, also behind a reused pid, and still count a running one
 * alive.
 *
 * Signal zero reaches a zombie. Under a parent that never collects, such as a
 * container's PID 1 that is not an init, a ttsx run directory or plugin build
 * lock owned by a killed process was never reclaimed (samchon/ttsc#1733). A pid
 * alone also names a later process, or one of another container with the same
 * host name (samchon/ttsc#2245).
 *
 * 1. Probe this running process: present, and not gone, everywhere, also by the
 *    identity it writes into its own records.
 * 2. Name this pid in another process table: never probed, so never gone.
 * 3. On Linux, start a shell that forks a short child and then replaces itself
 *    with `sleep`, which never collects it, and wait until the kernel reports
 *    that child a zombie.
 * 4. Assert every probe reports the zombie gone and the sleeping parent alive, and
 *    an earlier process with the parent's pid gone.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual probes run against real processes: the current one, a kernel-reported zombie and its live parent.
 * @evidence contracts/testing.md#independent-expectations The kernel's own /proc state, read here independently, establishes the zombie before the probes are asked; the shell's live sleep is the presence control.
 * @evidence contracts/testing.md#distinguishing-cases An uncollected zombie, live processes, a foreign process table and a later process with the same pid are separate rows; the unchanged ESRCH and remote-host decisions keep their existing owners.
 * @evidence contracts/testing.md#execution-ownership The unit runner discovers this export; it calls the three source owners in process and spawns only the shell and sleep it joins.
 */
export async function test_local_process_probe_counts_an_uncollected_zombie_as_exited(): Promise<void> {
  const hostname = os.hostname();
  const observe = (owner: ProcessIdentity.IOwner): string =>
    ProcessIdentity.observe(owner).result;
  const own = ProcessIdentity.of();
  assert.equal(probeLocalProcess(process.pid).result, "present");
  for (const owner of [own, { pid: process.pid, hostname }]) {
    assert.equal(observe(owner), "present");
    assert.equal(PluginBuildLockOwner.gone(owner), false);
  }
  const foreign = { ...own, scope: `${own.scope}/another`, start: "1" };
  assert.equal(observe(foreign), "remote");
  assert.equal(PluginBuildLockOwner.gone(foreign), false);
  if (process.platform !== "linux") return;

  const parent = spawn("sh", ["-c", "true & echo $!; exec sleep 60"], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const closed = new Promise<void>((resolve) => parent.once("close", resolve));
  try {
    const line = await new Promise<string>((resolve, reject) => {
      const reader = createInterface({ input: parent.stdout! });
      reader.once("line", (text) => {
        reader.close();
        // Keep draining so the pipe can end and the child can close.
        parent.stdout!.resume();
        resolve(text);
      });
      parent.once("error", reject);
    });
    const zombie = Number(line);
    assert.ok(Number.isSafeInteger(zombie) && zombie > 0, line);
    const state = (): string => {
      const stat = fs.readFileSync(`/proc/${zombie}/stat`, "utf8");
      return stat.charAt(stat.lastIndexOf(")") + 2);
    };
    const deadline = Date.now() + 10_000;
    while (state() !== "Z") {
      assert.ok(
        Date.now() < deadline,
        "the forked child never became a zombie",
      );
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    process.kill(zombie, 0);

    assert.equal(probeLocalProcess(zombie).result, "absent");
    assert.equal(observe({ pid: zombie, hostname }), "absent");
    assert.equal(PluginBuildLockOwner.gone({ pid: zombie, hostname }), true);

    const running = ProcessIdentity.of(parent.pid!);
    assert.match(running.start ?? "", /^\d+$/);
    assert.equal(probeLocalProcess(parent.pid!).result, "present");
    for (const owner of [running, { pid: parent.pid!, hostname }]) {
      assert.equal(observe(owner), "present");
      assert.equal(PluginBuildLockOwner.gone(owner), false);
    }
    const earlier = { ...running, start: String(Number(running.start) - 1) };
    assert.deepEqual(ProcessIdentity.observe(earlier), {
      result: "absent",
      state: "reused",
    });
    assert.equal(PluginBuildLockOwner.gone(earlier), true);
  } finally {
    parent.kill("SIGKILL");
    await closed;
  }
}

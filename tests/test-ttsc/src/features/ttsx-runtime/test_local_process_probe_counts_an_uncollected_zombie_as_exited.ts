import assert from "node:assert/strict";
import os from "node:os";

import { PluginBuildLockOwner } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginBuildLockOwner";
import { ProcessIdentity } from "../../../../../packages/ttsc/src/system/process/ProcessIdentity";
import { probeLocalProcess } from "../../../../../packages/ttsc/src/system/process/probeLocalProcess";

/**
 * Verifies which owner of a lock, run or reader token counts as ended, for
 * every answer a kernel gives and on every platform.
 *
 * Signal zero reaches a zombie. Under a parent that never collects, such as a
 * container's PID 1 that is not an init, a ttsx run directory or plugin build
 * lock owned by a killed process was never reclaimed (samchon/ttsc#1733). A pid
 * alone also names a later process, or one of another container with the same
 * host name (samchon/ttsc#2245).
 *
 * 1. Probe one pid under each pair of answers to signal zero and to the read of
 *    the Linux process record, and on a system without that record.
 * 2. Name the process table of each platform, also where a namespace or `/proc` is
 *    missing.
 * 3. Read records with and without a usable identity. Observe owners of this
 *    table, of another one, of an earlier ttsc version and behind a reused pid,
 *    and require a foreign pid never probed.
 * 4. Ask the running system about this process and an absent pid.
 *
 * @evidence contracts/testing.md#behavioral-verification The production probe, table name and observation run on supplied kernel answers, then on the running kernel's own.
 * @evidence contracts/testing.md#independent-expectations The record lines are authored in the field order of proc_pid_stat(5); a zombie with one thread has exited, any other process has not, and a record of another table says nothing about a local pid.
 * @evidence contracts/testing.md#distinguishing-cases Each row changes one answer: the refusal codes of the signal and of the read, the state, the thread count, a command name that imitates fields, the start time, the table, the host name's case and the missing members of older records.
 * @evidence contracts/testing.md#execution-ownership The case starts no process and writes no file; signal zero reaches only this process and a pid no system assigns.
 */
export function test_local_process_probe_counts_an_uncollected_zombie_as_exited(): void {
  // 1. The kernel's answers. A record line of proc_pid_stat(5): pid, command,
  // state, then the threads as the 20th and the start as the 22nd field.
  const refuse = (code: string) => (): never => {
    throw Object.assign(new Error(code), { code });
  };
  const line = (state: string, threads: number, command = "node"): string =>
    `7 (${command}) ${state} 1 7 7 0 -1 4194304 10 0 0 0 3 1 0 0 20 0 ${threads} 0 8812 0 0 184467440737 0\n`;
  const signal = (pid: number): void => assert.equal(pid, 7);
  const record = (text: string) => (pid: number) => {
    assert.equal(pid, 7);
    return text;
  };
  for (const [name, kernel, expected] of [
    [
      "no process",
      { signal: refuse("ESRCH") },
      { result: "absent", errorCode: "ESRCH" },
    ],
    [
      "no process, whatever the record",
      { signal: refuse("ESRCH"), record: record(line("S", 1)) },
      { result: "absent", errorCode: "ESRCH" },
    ],
    [
      "another failure",
      { signal: refuse("EINVAL"), record: record(line("Z", 1)) },
      { result: "unknown", errorCode: "EINVAL" },
    ],
    ["no records on this system", { signal }, { result: "present" }],
    [
      "another user, no records",
      { signal: refuse("EPERM") },
      { result: "unknown", errorCode: "EPERM" },
    ],
    [
      "running",
      { signal, record: record(line("R", 11)) },
      { result: "present", start: "8812" },
    ],
    [
      "sleeping",
      { signal, record: record(line("S", 1)) },
      { result: "present", start: "8812" },
    ],
    [
      "stopped",
      { signal, record: record(line("T", 1)) },
      { result: "present", start: "8812" },
    ],
    [
      "zombie",
      { signal, record: record(line("Z", 1)) },
      { result: "absent", state: "Z" },
    ],
    [
      "dead",
      { signal, record: record(line("X", 1)) },
      { result: "absent", state: "X" },
    ],
    [
      "ended leader, running threads",
      { signal, record: record(line("Z", 2)) },
      { result: "present", start: "8812" },
    ],
    [
      "command that imitates fields",
      { signal, record: record(line("S", 1, "a) Z 1 (b) Z")) },
      { result: "present", start: "8812" },
    ],
    [
      "zombie with such a command",
      { signal, record: record(line("Z", 1, "a) S 1 (b")) },
      { result: "absent", state: "Z" },
    ],
    [
      "another user, running",
      { signal: refuse("EPERM"), record: record(line("S", 1)) },
      { result: "unknown", errorCode: "EPERM", start: "8812" },
    ],
    [
      "another user, zombie",
      { signal: refuse("EPERM"), record: record(line("Z", 1)) },
      { result: "absent", state: "Z" },
    ],
    [
      "another user, hidden record",
      { signal: refuse("EPERM"), record: refuse("ENOENT") },
      { result: "unknown", errorCode: "EPERM" },
    ],
    [
      "collected before the read",
      { signal, record: refuse("ENOENT") },
      { result: "absent", errorCode: "ENOENT" },
    ],
    [
      "collected during the read",
      { signal, record: refuse("ESRCH") },
      { result: "absent", errorCode: "ESRCH" },
    ],
    [
      "unreadable record",
      { signal, record: refuse("EACCES") },
      { result: "unknown", errorCode: "EACCES" },
    ],
    [
      "cut record",
      { signal, record: record("7 (node) S 1") },
      { result: "present" },
    ],
  ] as const)
    assert.deepEqual(probeLocalProcess(7, kernel), expected, name);

  // 2. The process table.
  const boot = "/proc/sys/kernel/random/boot_id";
  const tableOf = (
    platform: NodeJS.Platform,
    files: Readonly<Record<string, string>>,
  ): string | undefined => {
    const get = (file: string): string => files[file] ?? refuse("ENOENT")();
    return ProcessIdentity.table(platform, "Build-Host", {
      read: get,
      link: get,
    });
  };
  const container = {
    [boot]: "b7e1\n",
    "/proc/self/ns/pid": "pid:[4026531836]",
    "/proc/self/ns/time": "time:[4026531834]",
  };
  const linux = "linux/b7e1/pid:[4026531836]/time:[4026531834]";
  assert.equal(tableOf("linux", container), linux);
  assert.equal(
    tableOf("linux", { ...container, "/proc/self/ns/time": undefined! }),
    "linux/b7e1/pid:[4026531836]/",
  );
  for (const missing of [boot, "/proc/self/ns/pid"])
    assert.equal(
      tableOf("linux", { ...container, [missing]: undefined! }),
      undefined,
      missing,
    );
  assert.equal(tableOf("win32", {}), "win32/build-host");
  assert.equal(tableOf("darwin", {}), "darwin/build-host");

  // 3. The recorded owner. Signal zero to pid 0 asks the own process group.
  for (const [record, owner] of [
    [
      { hostname: "a", pid: 7, scope: "", start: 8812 },
      { hostname: "a", pid: 7 },
    ],
    [
      { hostname: "a", pid: 1, scope: linux, start: "8812", more: true },
      { hostname: "a", pid: 1, scope: linux, start: "8812" },
    ],
    ...[0, -7, 1.5, "7"].map((pid) => [{ hostname: "a", pid }, null]),
    [{ hostname: "", pid: 7 }, null],
    [{ pid: 7 }, null],
    [null, null],
  ])
    assert.deepEqual(ProcessIdentity.read(record), owner);
  const running = { result: "present", start: "8812" } as const;
  const owner = { hostname: "build-host", pid: 7 };
  for (const [name, recorded, host, answer, expected] of [
    [
      "same process",
      { ...owner, scope: linux, start: "8812" },
      linux,
      running,
      { result: "present" },
    ],
    [
      "later process with its pid",
      { ...owner, scope: linux, start: "8811" },
      linux,
      running,
      { result: "absent", state: "reused" },
    ],
    [
      "later process of another user",
      { ...owner, scope: linux, start: "8811" },
      linux,
      { result: "unknown", errorCode: "EPERM", start: "8812" },
      { result: "absent", state: "reused" },
    ],
    [
      "record without a start",
      { ...owner, scope: linux },
      linux,
      running,
      { result: "present" },
    ],
    [
      "system without starts",
      { ...owner, scope: linux, start: "8811" },
      linux,
      { result: "present" },
      { result: "present" },
    ],
    [
      "ended",
      { ...owner, scope: linux, start: "8812" },
      linux,
      { result: "absent", errorCode: "ESRCH" },
      { result: "absent", errorCode: "ESRCH" },
    ],
    [
      "unknown",
      { ...owner, scope: linux },
      linux,
      { result: "unknown", errorCode: "EPERM" },
      { result: "unknown", errorCode: "EPERM" },
    ],
    [
      "older record of this host",
      { ...owner, hostname: "BUILD-HOST" },
      linux,
      running,
      { result: "present" },
    ],
    [
      "older record of another host",
      { ...owner, hostname: "other" },
      linux,
      undefined,
      { result: "remote" },
    ],
    [
      "another container, same host name",
      { ...owner, scope: "linux/b7e1/pid:[1]/" },
      linux,
      undefined,
      { result: "remote" },
    ],
    [
      "named table where this one has no name",
      { ...owner, scope: linux },
      "",
      undefined,
      { result: "remote" },
    ],
  ] as const)
    assert.deepEqual(
      ProcessIdentity.observe(
        recorded,
        { hostname: "Build-Host", scope: host },
        (pid) => {
          assert.equal(pid, 7);
          assert.ok(answer !== undefined, `${name}: a foreign pid was probed`);
          return answer;
        },
      ),
      expected,
      name,
    );

  // 4. The running system.
  const own = ProcessIdentity.of();
  const hostname = os.hostname();
  assert.equal(own.hostname, hostname);
  assert.equal(own.pid, process.pid);
  assert.equal(own.scope, ProcessIdentity.table());
  assert.equal(probeLocalProcess(process.pid).result, "present");
  assert.equal(/^\d+$/.test(own.start ?? ""), process.platform === "linux");
  const absent = 2_147_483_646;
  for (const [recorded, result] of [
    [own, "present"],
    [{ hostname, pid: process.pid }, "present"],
    [{ ...own, pid: absent }, "absent"],
    [{ hostname, pid: absent }, "absent"],
    [{ ...own, pid: absent, scope: `${own.scope}/another` }, "remote"],
  ] as const) {
    assert.equal(ProcessIdentity.observe(recorded).result, result);
    assert.equal(PluginBuildLockOwner.gone(recorded), result === "absent");
  }
}

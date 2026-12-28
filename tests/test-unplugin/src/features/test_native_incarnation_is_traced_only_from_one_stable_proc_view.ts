import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { traceNativeIncarnation } from "../../../../packages/unplugin/src/core/tracing/traceNativeIncarnation";
import { TestProject } from "../../../utils/src/TestProject";

/**
 * Verifies a trace names a child's incarnation only from two equal samples of
 * its own proc record.
 *
 * A trace that names the wrong incarnation sends the reader of a failed run
 * after a process that was never the child. The proc view is a directory of
 * authored files, so every system reads the same records.
 *
 * 1. Read one stable record whose command name holds a space and a parenthesis.
 * 2. Move the start time or a namespace between two samples, and name another
 *    parent.
 * 3. Remove, malform and overfill the record, and use another platform.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual observation reads authored proc files through its native file reads; only the namespace links and the observing process are supplied.
 * @evidence contracts/testing.md#independent-expectations Fields 3, 4 and 22 of proc(5) stat fix the expected state, parent and start ticks.
 * @evidence contracts/testing.md#distinguishing-cases One stable view contrasts with a moved start, a moved namespace, a foreign parent, and absent, malformed or oversized records.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over a temporary directory. No process starts.
 */
export function test_native_incarnation_is_traced_only_from_one_stable_proc_view(): void {
  const proc = TestProject.tmpdir("ttsc-unplugin-proc-");
  const record = path.join(proc, "77", "stat");
  const stat = (parent: number, ticks: number | string, state = "S"): string =>
    `77 (a b) c) ${state} ${parent} ${Array.from({ length: 17 }, () => "0").join(" ")} ${ticks} 1 2\n`;
  const write = (text: string): void => fs.writeFileSync(record, text);
  fs.mkdirSync(path.dirname(record));
  fs.mkdirSync(path.join(proc, "sys", "kernel", "random"), { recursive: true });
  fs.writeFileSync(path.join(proc, "sys/kernel/random/boot_id"), "boot-1\n");
  let links = 0;
  /** Called before each namespace link is read; the first two precede it. */
  let onLink: (index: number) => string | undefined = () => undefined;
  /** Called before each proc path is composed. */
  let onRead = (): void => undefined;
  const trace = (pid: number | undefined = 77, platform = "linux") => {
    links = 0;
    return traceNativeIncarnation(pid, {
      platform: platform as NodeJS.Platform,
      pid: 5,
      get proc() {
        onRead();
        return proc;
      },
      readlink: (file) =>
        onLink(links++) ?? (file.endsWith("pid") ? "pid:[41]" : "mnt:[42]"),
    });
  };

  write(stat(5, 900, "Z"));
  const identity = fs.statSync(proc, { bigint: true });
  assert.deepEqual(trace(), {
    outcome: "observed",
    pid: 77,
    startTicks: "900",
    state: "Z",
    view: {
      bootId: "boot-1",
      pidNamespace: "pid:[41]",
      mountNamespace: "mnt:[42]",
      procDevice: identity.dev.toString(),
      procInode: identity.ino.toString(),
    },
  });

  const unstable = { outcome: "unstable", pid: 77 };
  write(stat(6, 900));
  assert.deepEqual(trace(), unstable, "another process's child");
  let ticks = 900;
  onRead = () => write(stat(5, ticks++));
  assert.deepEqual(trace(), unstable, "the start time moved between samples");
  onRead = () => undefined;
  write(stat(5, 900));
  onLink = (index) => (index === 2 ? "pid:[43]" : undefined);
  assert.deepEqual(trace(), unstable, "a view moved between its samples");

  const invalid = {
    outcome: "unavailable",
    pid: 77,
    errorCode: "observation-failed",
  };
  onLink = (index) => (index === 1 ? "mnt" : undefined);
  assert.deepEqual(trace(), invalid, "a namespace link without an identity");
  onLink = () => undefined;
  for (const text of [
    "78 (x) S 5\n",
    "77 (x\n",
    "77 (x) S 5\n",
    stat(5, "later"),
    stat(5, 900, "?"),
    stat(5, 900) + " ".repeat(4096),
  ]) {
    write(text);
    assert.deepEqual(trace(), invalid, text.slice(0, 20));
  }
  fs.rmSync(record);
  assert.deepEqual(trace(), { ...invalid, errorCode: "ENOENT" });
  assert.deepEqual(trace(77, "win32"), { outcome: "unavailable", pid: 77 });
  assert.deepEqual(traceNativeIncarnation(undefined), {
    outcome: "unavailable",
    pid: null,
  });
}

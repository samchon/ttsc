import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { captureProcessOutput } from "../../../../../packages/ttsc/src/compiler/internal/captureProcessOutput";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a replaced build lock cannot redirect diagnostics or cleanup
 * (#3365).
 *
 * 1. Write both streams through the descriptors inherited by a compiler.
 * 2. Point the lock at a new holder with different output under the same names.
 * 3. Read the original streams, dispose twice and inspect the new holder.
 *
 * @evidence contracts/testing.md#behavioral-verification The production capture opens real files under a replaceable lock directory and reads after the switch.
 * @evidence contracts/testing.md#independent-expectations Only bytes written through the first holder's descriptors belong to its command. The second holder owns both replacement files.
 * @evidence contracts/testing.md#distinguishing-cases Repeated positional reads cover raw bytes and text. A replacement with both files exposes misdirected reads and removal. The publication test also covers a missing capture.
 * @evidence contracts/testing.md#execution-ownership This compiler unit uses a private junction and writes to the two descriptors without starting a process.
 */
export function test_captureprocessoutput_keeps_its_streams_across_lock_replacement(): void {
  const root = TestProject.tmpdir("ttsc-capture-");
  const first = path.join(root, "first");
  const next = path.join(root, "next");
  const current = path.join(root, "current");
  fs.mkdirSync(first);
  TestProject.writeFiles(next, {
    "capture/stdout": "next output",
    "capture/stderr": "next error",
  });
  fs.symlinkSync(first, current, "junction");
  const capture = captureProcessOutput({}, path.join(current, "capture"));
  const bytes = Buffer.from([0, 255, 128, 10]);
  try {
    fs.writeSync(capture.stdoutFd, bytes);
    fs.writeSync(capture.stderrFd, "compiler error");
    fs.unlinkSync(current);
    fs.symlinkSync(next, current, "junction");
    assert.equal(
      capture.read("stderr", undefined),
      "compiler error",
      "read the next holder's diagnostics",
    );
    assert.deepEqual(capture.read("stdout", "buffer"), bytes);
    assert.equal(capture.read("stderr", "utf8"), "compiler error");
  } finally {
    capture.dispose();
    fs.unlinkSync(current);
  }
  capture.dispose();
  assert.throws(() => capture.read("stdout", "buffer"), /already disposed/);
  assert.equal(
    fs.readFileSync(path.join(next, "capture/stdout"), "utf8"),
    "next output",
  );
  assert.equal(
    fs.readFileSync(path.join(next, "capture/stderr"), "utf8"),
    "next error",
  );
}

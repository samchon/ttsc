import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { appendTraceRow } from "../../../../../packages/ttsc/src/internal/appendTraceRow";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that a stopped worker cannot expose an empty trace (#3502).
 *
 * 1. Inspect the directory before writing and after a partial write.
 * 2. Interrupt a write and block a rename. Check both cleanups.
 * 3. Retry and append a second row to the published stream.
 *
 * @evidence contracts/testing.md#behavioral-verification Reads the actual file during and after the writer's append operation.
 * @evidence contracts/testing.md#independent-expectations Literal rows define the expected stream and its order.
 * @evidence contracts/testing.md#distinguishing-cases The first row stays private until close. The second sees the first row. A missing stream cannot be recreated by an append.
 * @evidence contracts/testing.md#execution-ownership One private temporary directory and synchronous writes exercise interruption without a worker or a timer.
 */
export function test_trace_row_publication(): void {
  const root = TestProject.tmpdir("trace-row-");
  const file = path.join(root, "writer.jsonl");
  const interrupted = new Error("interrupted");
  const first = '{"sequence":1}\n';
  const second = '{"sequence":2}\n';
  const visible: boolean[] = [];
  assert.throws(
    () =>
      appendTraceRow(file, true, (fd) => {
        visible.push(fs.existsSync(file));
        fs.writeSync(fd, "{");
        visible.push(fs.existsSync(file));
        throw interrupted;
      }),
    (error) => error === interrupted,
  );
  assert.deepEqual(visible, [false, false], "first trace row exposed");
  assert.deepEqual(fs.readdirSync(root), []);

  fs.mkdirSync(file);
  assert.throws(() =>
    appendTraceRow(file, true, (fd) => {
      fs.writeSync(fd, first);
    }),
  );
  assert.deepEqual(fs.readdirSync(root), ["writer.jsonl"]);
  fs.rmdirSync(file);
  appendTraceRow(file, true, (fd) => {
    fs.writeSync(fd, first);
    assert.equal(fs.existsSync(file), false);
  });
  appendTraceRow(file, false, (fd) => {
    assert.equal(fs.readFileSync(file, "utf8"), first);
    fs.writeSync(fd, second);
  });
  assert.equal(fs.readFileSync(file, "utf8"), first + second);
  fs.unlinkSync(file);
  assert.throws(() => appendTraceRow(file, false, () => {}), {
    code: "ENOENT",
  });
  assert.deepEqual(fs.readdirSync(root), []);
}

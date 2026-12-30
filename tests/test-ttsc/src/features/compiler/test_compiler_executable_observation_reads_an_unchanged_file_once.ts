import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isMainThread } from "node:worker_threads";

import { CompilerArgumentsInspection } from "../../../../../packages/ttsc/src/compiler/internal/CompilerArgumentsInspection";
import { digestFile } from "../../../../../packages/ttsc/src/internal/digestFile";
import { runCoverageCase } from "../../../../utils/src/internal/runCoverageCase";
import { countCalls } from "../../internal/countCalls";

/**
 * Verifies the observation of a compiler executable reads its bytes once while
 * its metadata holds, and never holds all of them.
 *
 * Every emitting build observes the compiler before and after the emission, and
 * each observation read and hashed all of its tens of megabytes
 * (samchon/ttsc#2325). The digest may be kept only while the metadata proves
 * the bytes, so a file written a moment ago is read each time.
 *
 * The launcher then blocks until the compiler ends, so a buffer of the whole
 * executable stayed beside the compiler's memory (samchon/ttsc#2896).
 *
 * 1. Observe an old repository file twice as an executable: one read, one answer.
 * 2. Observe it as a source, which keeps no digest: another read.
 * 3. Observe a file written just now twice, replace its content at the same size
 *    and observe again: three reads, and the last answer differs.
 * 4. Digest a file longer than three reads, and require one buffer of 64 KiB for
 *    all of them and the digest of the bytes. A reader of the whole file has to
 *    fail the same check.
 * 5. Observe the file without a supplied reader, and count that reader's calls.
 *
 * @evidence contracts/testing.md#behavioral-verification The production observation runs over real files, and the supplied reader performs the real read while it counts.
 * @evidence contracts/testing.md#independent-expectations The authored sequence of observations and writes decides each count, and the replaced content decides that the last answer differs. The digest of the large file comes from Node's own hash of the authored bytes.
 * @evidence contracts/testing.md#distinguishing-cases An old file, the same file as a source and a file written just now separate a proved digest from one that merely has the same path or size. The long file ends with bytes of its own, so a digest of its first part differs, and a reader that takes it whole is refused.
 * @evidence contracts/testing.md#execution-ownership A fresh worker counts the calls; the case owns its temporary file and only reads the repository file. No verdict depends on the memory of the process.
 */
export async function test_compiler_executable_observation_reads_an_unchanged_file_once(): Promise<void> {
  if (isMainThread) return runCoverageCase(import.meta.url);
  let reads = 0;
  const observe = (file: string, kind: "source" | "executable") =>
    CompilerArgumentsInspection.observeInputFile(file, kind, (location) => {
      ++reads;
      return digestFile(location);
    });

  const old = fileURLToPath(
    new URL("../../../../../packages/ttsc/go.mod", import.meta.url),
  );
  const first = observe(old, "executable");
  assert.equal(observe(old, "executable"), first);
  assert.equal(reads, 1);
  observe(old, "source");
  assert.equal(reads, 2);

  reads = 0;
  const fresh = path.join(TestProject.tmpdir("ttsc-executable-"), "compiler");
  fs.writeFileSync(fresh, "first");
  const before = observe(fresh, "executable");
  assert.equal(observe(fresh, "executable"), before);
  fs.writeFileSync(fresh, "other");
  assert.notEqual(observe(fresh, "executable"), before);
  assert.equal(reads, 3);

  // 4.
  const bytes = Buffer.alloc(3 * PART + 10);
  bytes.write("end", bytes.length - 3);
  fs.writeFileSync(fresh, bytes);
  const expected = createHash("sha256").update(bytes).digest("hex");
  const judge = (digest: typeof digestFile): void => {
    const buffers = new Set<Buffer>();
    const answer = digest(fresh, (descriptor, buffer, ...rest) => {
      buffers.add(buffer);
      return fs.readSync(descriptor, buffer, ...rest);
    });
    assert.equal(answer, expected);
    assert.deepEqual(
      [...buffers].map((buffer) => buffer.length),
      [PART],
      "buffers held for the file",
    );
  };
  judge(digestFile);
  assert.throws(
    () =>
      judge((file, read = fs.readSync) => {
        const whole = Buffer.alloc(fs.statSync(file).size);
        const descriptor = fs.openSync(file, "r");
        try {
          read(descriptor, whole, 0, whole.length, null);
        } finally {
          fs.closeSync(descriptor);
        }
        return createHash("sha256").update(whole).digest("hex");
      }),
    /buffers held for the file/,
  );

  // 5.
  let observed = "";
  const calls = await countCalls("/digestFile.ts", "digestFile", () => {
    observed = CompilerArgumentsInspection.observeInputFile(
      fresh,
      "executable",
    );
  });
  assert.equal(calls, 1, "the observation reads through another reader");
  assert.equal((JSON.parse(observed) as string[])[2], expected);
}

/** What one read may take. */
const PART = 64 * 1024;

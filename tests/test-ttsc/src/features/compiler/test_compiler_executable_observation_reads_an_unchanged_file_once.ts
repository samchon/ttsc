import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { CompilerArgumentsInspection } from "../../../../../packages/ttsc/src/compiler/internal/CompilerArgumentsInspection";
import { digestFile } from "../../../../../packages/ttsc/src/internal/digestFile";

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
 * 4. Observe a file of 48 MiB with the production reader: the process holds no
 *    buffer near that size afterwards, and the digest is the one of the bytes.
 *
 * @evidence contracts/testing.md#behavioral-verification The production observation runs over real files, and the supplied reader performs the real read while it counts.
 * @evidence contracts/testing.md#independent-expectations The authored sequence of observations and writes decides each count, and the replaced content decides that the last answer differs. The digest of the large file comes from Node's own hash of the authored bytes.
 * @evidence contracts/testing.md#distinguishing-cases An old file, the same file as a source and a file written just now separate a proved digest from one that merely has the same path or size. The large file is longer than one read, so a digest of its first part differs.
 * @evidence contracts/testing.md#execution-ownership The unit runner discovers this named export; it owns its temporary file and only reads the repository file.
 */
export function test_compiler_executable_observation_reads_an_unchanged_file_once(): void {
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

  const bytes = Buffer.alloc(48 * 1024 * 1024);
  bytes.write("end", bytes.length - 3);
  fs.writeFileSync(fresh, bytes);
  const { arrayBuffers } = process.memoryUsage();
  const [, , digest] = JSON.parse(
    CompilerArgumentsInspection.observeInputFile(fresh, "executable"),
  ) as string[];
  const held = process.memoryUsage().arrayBuffers - arrayBuffers;
  assert.ok(held < 1024 * 1024, `the observation left ${held} bytes`);
  assert.equal(digest, createHash("sha256").update(bytes).digest("hex"));
}

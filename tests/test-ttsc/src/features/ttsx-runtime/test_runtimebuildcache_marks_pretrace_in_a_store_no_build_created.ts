import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";

/**
 * Verifies that the pretrace marker reaches a runtime build store no build has
 * created yet, under the guard publication uses.
 *
 * A build whose input lies on a device without a clock reference leaves a
 * marker so the next build of the same identity traces before compiling. The
 * marker went to the store's `runtime-builds` directory, which exists only
 * after a first publication, and its failed write was swallowed: every later
 * build missed, rebuilt and recorded nothing.
 *
 * 1. Mark an absent store: the store and an empty marker are created, and a second
 *    mark keeps the existing marker.
 * 2. Prepare a store under a guard that admits it, one that refuses it and one
 *    that is a link, and observe the guard's argument and each answer.
 * 3. Mark a refused store, a linked one, one below a file and one under a name too
 *    long: none is written, and each refusal names its reason.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls the production markPretrace and prepareDirectory on owned stores and asserts the created entries, the answers and the reported reasons.
 * @evidence contracts/testing.md#independent-expectations The documented store layout, the fixture's own guard and link, and the documented reason codes define every expectation.
 * @evidence contracts/testing.md#distinguishing-cases An absent store, an existing marker, an admitted, a refused, a linked and an unwritable store.
 * @evidence contracts/testing.md#execution-ownership A unit test that calls repository source in-process on its own temporary tree, removing its link before cleanup.
 */
export function test_runtimebuildcache_marks_pretrace_in_a_store_no_build_created(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-pretrace-marker-")),
  );
  const links: string[] = [];
  try {
    const project = path.join(root, "tsconfig.json");
    const store = path.join(root, "cache", "runtime-builds");
    const marker = path.join(store, "pretrace-identity");
    assert.equal(
      RuntimeBuildCache.markPretrace(marker, undefined, project),
      undefined,
    );
    assert.equal(fs.lstatSync(store).isDirectory(), true);
    assert.equal(fs.readFileSync(marker, "utf8"), "");
    assert.equal(
      RuntimeBuildCache.markPretrace(marker, undefined, project),
      undefined,
    );
    assert.deepEqual(fs.readdirSync(store), ["pretrace-identity"]);

    const asked: string[] = [];
    const admitted = path.join(root, "admitted", "runtime-builds");
    assert.equal(
      RuntimeBuildCache.prepareDirectory(admitted, (directory) => {
        asked.push(directory);
        return true;
      }),
      "ready",
    );
    assert.deepEqual(asked, [admitted]);
    assert.equal(fs.lstatSync(admitted).isDirectory(), true);
    const refused = path.join(root, "refused", "runtime-builds");
    assert.equal(
      RuntimeBuildCache.prepareDirectory(refused, () => false),
      "refused",
    );
    assert.equal(fs.existsSync(path.dirname(refused)), false);
    const target = path.join(root, "target");
    fs.mkdirSync(target);
    const linked = path.join(root, "linked");
    fs.symlinkSync(target, linked, "junction");
    links.push(linked);
    assert.equal(RuntimeBuildCache.prepareDirectory(linked), "aliased");

    const unwritable = path.join(marker, "runtime-builds");
    for (const [directory, canChange, reason] of [
      [refused, () => false, "pretrace-marker-refused"],
      [linked, undefined, "aliased-cache-directory"],
      [unwritable, undefined, "pretrace-marker-unwritable"],
    ] as const)
      assert.equal(
        RuntimeBuildCache.markPretrace(
          path.join(directory, "pretrace-identity"),
          canChange,
          project,
        ),
        reason,
      );
    // A name no filesystem takes fails in the write, not in the preparation.
    assert.equal(
      RuntimeBuildCache.markPretrace(
        path.join(store, "p".repeat(300)),
        undefined,
        project,
      ),
      "pretrace-marker-unwritable",
    );
    assert.equal(fs.existsSync(path.dirname(refused)), false);
    assert.deepEqual(fs.readdirSync(target), []);
  } finally {
    for (const link of links) {
      if (process.platform === "win32") fs.rmdirSync(link);
      else fs.unlinkSync(link);
    }
    fs.rmSync(root, { recursive: true, force: true });
  }
}

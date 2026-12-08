import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";

/**
 * Verifies a document is restored as a run bundle only when no output names the
 * bundle's own file, and that only names which can alias it are asked.
 *
 * Restoring placed the bundle, then asked the filesystem about the first name
 * of every output, so a warm start of a large build paid one metadata request
 * per output. Only a name starting with a dot can fold to the artifact's own,
 * and only one with a tilde can be its short name, so those alone are asked.
 *
 * 1. Restore a document of ordinary outputs: it becomes the run bundle, and no
 *    output name is asked of the filesystem.
 * 2. Restore one whose output is the artifact's exact name, and one whose output
 *    is its name in other letter case: the first is refused on every host, the
 *    second exactly where the host folds case.
 *
 * @evidence contracts/testing.md#behavioral-verification The production archive and restore run over real files; the metadata requests restore makes are observed at the filesystem call.
 * @evidence contracts/testing.md#independent-expectations The host's case folding is observed directly by creating a file and asking for its other-case spelling, not taken from the code under test.
 * @evidence contracts/testing.md#distinguishing-cases Ordinary names, the exact artifact name and its other-case spelling separate acceptance, refusal on every host and host-dependent refusal.
 * @evidence contracts/testing.md#execution-ownership The test owns its temporary tree, restores the patched filesystem call and removes the tree.
 */
export function test_runtimeemitbundle_refuses_an_output_that_aliases_the_artifact(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-emit-alias-"));
  const lstatSync = fs.lstatSync;
  try {
    let document = 0;
    const restore = (names: string[]): boolean => {
      const file = path.join(root, `document-${++document}.emit`);
      RuntimeEmitBundle.archive(
        file,
        names.map((name) => [name, Buffer.from("exports.value = 1;\n")]),
        JSON.stringify({ owner: "alias test" }),
      );
      const run = path.join(root, `run-${document}`);
      fs.mkdirSync(run);
      return RuntimeEmitBundle.restore(
        file,
        run,
        RuntimeEmitBundle.inspect(file).names,
      );
    };

    const asked: string[] = [];
    (fs as { lstatSync: typeof fs.lstatSync }).lstatSync = ((
      file: fs.PathLike,
      ...rest: unknown[]
    ) => {
      asked.push(String(file));
      return (lstatSync as (...args: unknown[]) => unknown)(file, ...rest);
    }) as typeof fs.lstatSync;
    const ordinary = Array.from({ length: 64 }, (_, index) => `m${index}.js`);
    assert.equal(restore(ordinary), true, "ordinary outputs are bundled");
    assert.deepEqual(
      asked.filter((file) =>
        ordinary.some((name) => path.basename(file) === name),
      ),
      [],
      "no ordinary output name is asked of the filesystem",
    );
    (fs as { lstatSync: typeof fs.lstatSync }).lstatSync = lstatSync;

    assert.equal(
      restore(["main.js", RuntimeEmitBundle.filename]),
      false,
      "an output named as the artifact is never bundled",
    );
    const probe = path.join(root, "Probe");
    fs.writeFileSync(probe, "");
    const folds = fs.existsSync(path.join(root, "pROBE"));
    assert.equal(
      restore(["main.js", RuntimeEmitBundle.filename.toUpperCase()]),
      !folds,
      folds
        ? "an other-case alias of the artifact is refused on this host"
        : "an other-case name is a distinct file on this host",
    );
  } finally {
    (fs as { lstatSync: typeof fs.lstatSync }).lstatSync = lstatSync;
    RuntimeEmitBundle.release();
    fs.rmSync(root, { recursive: true, force: true });
  }
}

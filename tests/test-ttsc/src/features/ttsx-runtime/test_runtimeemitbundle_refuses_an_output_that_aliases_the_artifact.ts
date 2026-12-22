import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { placeRunBundle } from "../../internal/placeRunBundle";

/**
 * Verifies a document is restored as a run bundle only when no output names the
 * bundle's own file, and that only names which can alias it are asked.
 *
 * Restoring placed the bundle, then asked the filesystem about the first name
 * of every output, so a warm start of a large build paid one metadata request
 * per output. Only a name starting with a dot can fold to the artifact's own,
 * and only one with a tilde can be its short name, so those alone are asked.
 *
 * 1. Restore an ordinary name longer than a filesystem accepts: it becomes the
 *    run bundle, since nothing asks about it.
 * 2. Restore an output of the artifact's exact name, which every host refuses.
 * 3. Restore its name in other letter case, which is refused exactly where the
 *    host folds case.
 *
 * @evidence contracts/testing.md#behavioral-verification The production archive and restore run over real files, and restore's answer shows whether an output was asked about.
 * @evidence contracts/testing.md#independent-expectations POSIX filesystems refuse a component over 255 bytes with an error restore does not accept, so an answer proves the name unasked. The host's case folding is observed by creating a file and asking for its other-case spelling.
 * @evidence contracts/testing.md#distinguishing-cases An ordinary name, the same name asked because it starts with a dot, the exact artifact name and its other-case spelling separate acceptance, the request, refusal on every host and host-dependent refusal.
 * @evidence contracts/testing.md#execution-ownership The test owns and removes its temporary tree, and replaces no function.
 */
export function test_runtimeemitbundle_refuses_an_output_that_aliases_the_artifact(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-emit-alias-"));
  try {
    let runs = 0;
    const restore = (...names: string[]): boolean => {
      const run = path.join(root, `run-${++runs}`);
      fs.mkdirSync(run);
      return placeRunBundle(
        run,
        names.map((name) => [name, "exports.value = 1;\n"]),
      );
    };

    const long = "m".repeat(300) + ".js";
    assert.equal(restore("main.js", long), true, "an ordinary name is unasked");
    if (process.platform !== "win32")
      assert.throws(
        () => restore("main.js", "." + long),
        { code: "ENAMETOOLONG" },
        "a name that can alias the artifact is asked",
      );

    assert.equal(
      restore("main.js", RuntimeEmitBundle.filename),
      false,
      "an output named as the artifact is never bundled",
    );
    const probe = path.join(root, "Probe");
    fs.writeFileSync(probe, "");
    const folds = fs.existsSync(path.join(root, "pROBE"));
    assert.equal(
      restore("main.js", RuntimeEmitBundle.filename.toUpperCase()),
      !folds,
      folds
        ? "an other-case alias of the artifact is refused on this host"
        : "an other-case name is a distinct file on this host",
    );
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

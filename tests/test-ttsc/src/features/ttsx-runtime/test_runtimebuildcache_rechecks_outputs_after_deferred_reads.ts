import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that deferred publication cannot store equal-size replacements.
 * The program owns its directory between the publisher's batches (#3414).
 *
 * 1. Defer a fresh build or adopt one previously parked.
 * 2. After a read batch, rewrite the outputs with different equal-length text.
 * 3. Repeat with a change before parking and with unchanged files.
 * 4. Require a fresh producer after each edit and reuse only intact scripts.
 *
 * @evidence contracts/testing.md#behavioral-verification The real publication advances through its read promises. Files change while the publisher is suspended. The next request reads the served bytes.
 * @evidence contracts/testing.md#independent-expectations The producer always writes the same known text. The consumer overwrites every file so directory enumeration order cannot hide the change.
 * @evidence contracts/testing.md#distinguishing-cases One file beyond a batch exposes mixed publication from either producer. A direct park skips every step. An intact adoption still publishes.
 * @evidence contracts/testing.md#execution-ownership This unit creates and changes private files with an in-process producer and no worker process.
 */
export async function test_runtimebuildcache_rechecks_outputs_after_deferred_reads(): Promise<void> {
  const root = TestProject.tmpdir("ttsx-output-reads-");
  let sequence = 0;
  for (const mode of ["fresh", "adopted", "park", "intact"]) {
    const directory = path.join(root, mode);
    const count = mode === "fresh" || mode === "adopted" ? 513 : 1;
    let builds = 0;
    const request = () => {
      const emitDir = path.join(root, `run-${++sequence}`);
      fs.mkdirSync(emitDir);
      let publication: RuntimeBuildCache.Publication | undefined;
      RuntimeBuildCache.run({
        directory,
        emitDir,
        identity: () => "project",
        replay: () => undefined,
        admit: () => true,
        recordParked: (result) => result,
        defer: (pending) => (publication = pending),
        build: () => {
          builds++;
          for (let i = 0; i < count; ++i)
            fs.writeFileSync(path.join(emitDir, `${i}.js`), "built");
          return {
            status: 0,
            diagnostics: [],
            stdout: "",
            stderr: "",
            compilerObservations: {},
          };
        },
      });
      return { emitDir, publication };
    };
    if (mode === "adopted" || mode === "intact") request().publication!.park();
    const { emitDir, publication } = request();
    assert.equal(builds, 1);
    assert.ok(publication);
    const replace = () => {
      for (const name of fs.readdirSync(emitDir)) {
        const file = path.join(emitDir, name);
        fs.writeFileSync(file, "other");
        fs.utimesSync(file, 100, 100);
      }
    };
    if (mode === "park") {
      replace();
      publication.park();
    } else {
      let batches = 0;
      for (;;) {
        const step = publication.step();
        if (step === true) break;
        if (step === false) continue;
        await step;
        if (++batches === 1 && mode !== "intact") replace();
      }
      assert.ok(batches > 0);
    }
    const next = request();
    next.publication?.abandon();
    assert.equal(
      builds,
      mode === "intact" ? 1 : 2,
      "mixed output generation reached the store",
    );
    for (let i = 0; i < count; ++i)
      assert.equal(
        fs.readFileSync(path.join(next.emitDir, `${i}.js`), "utf8"),
        "built",
      );
  }
}

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a reader takes the build of a producer that finished after the
 * reader's last miss and before the reader took the lock.
 *
 * 1. Publish a document or park a build at the miss, with and without a newly
 *    registered variable. The reader must get the producer's exact bytes.
 * 2. Change the variable or refuse the published input proof. The reader must
 *    build once for its own inputs.
 *
 * @evidence contracts/testing.md#behavioral-verification Two requests use the real admission and publication paths. The miss notification orders them without a scheduling race.
 * @evidence contracts/testing.md#independent-expectations Each build writes its role. The output bytes and ordered producer names identify any duplicate work.
 * @evidence contracts/testing.md#distinguishing-cases Inline and parked publications can appear under an existing key or a new variable set. A different value cannot serve the reader.
 * @evidence contracts/testing.md#execution-ownership The requests run synchronously in one unit with separate output directories and a private store.
 */
export function test_runtimebuildcache_rechecks_a_cold_miss_at_admission(): void {
  for (const park of [false, true])
    for (const mode of [undefined, "same", "different", "stale"]) {
      const root = TestProject.tmpdir("ttsx-missed-publication-");
      const builds: string[] = [];
      let published = false;
      const run = (role: string, value: string | undefined): string => {
        const emitDir = path.join(root, role);
        fs.mkdirSync(emitDir);
        const output = path.join(emitDir, "main.js");
        let pending: RuntimeBuildCache.Publication | undefined;
        RuntimeBuildCache.run({
          directory: path.join(root, "store"),
          emitDir,
          identity: () => "shared",
          environmentValue: () => value,
          admit: (result) => result.environmentInputs?.MODE === value,
          replay: () =>
            role === "reader" && mode === "stale" ? "changed.ts" : undefined,
          defer: park ? (job) => (pending = job) : undefined,
          recordParked: (result) => result,
          onDecision: ({ reason }) => {
            if (published || reason !== "document-missing") return;
            published = true;
            run("producer", mode === undefined ? undefined : "same");
          },
          build: () => {
            builds.push(role);
            fs.writeFileSync(output, role);
            return {
              status: 0,
              stdout: "",
              stderr: "",
              diagnostics: [],
              compilerObservations: {},
              emittedSources: { [output]: [path.join(root, "main.ts")] },
              environmentInputs:
                value === undefined ? undefined : { MODE: value },
            };
          },
        });
        const text = fs.readFileSync(output, "utf8");
        pending?.park();
        return text;
      };
      const answer = run("reader", mode === "stale" ? "same" : mode);
      const different = mode === "different" || mode === "stale";
      assert.deepEqual(
        builds,
        different ? ["producer", "reader"] : ["producer"],
        "compiled again after another run published",
      );
      assert.equal(answer, different ? "reader" : "producer");
    }
}

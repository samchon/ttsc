import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a reused build passes over the record of its outputs once.
 *
 * Every warm run checks that each output of the record is stored, and names it
 * from its own directory. A large project has thousands of them, and one pass
 * serves both (samchon/ttsc#3258).
 *
 * 1. Store a build, served from one file and as files.
 * 2. Reuse it, and count how often the keys of its record are listed.
 *
 * @evidence contracts/testing.md#behavioral-verification The maintained store publishes and restores real bytes. A forwarding view of the record that the store itself read counts the listings.
 * @evidence contracts/testing.md#independent-expectations Checking membership and relocating need one pass over the same keys.
 * @evidence contracts/testing.md#distinguishing-cases Both ways to serve a build; the decision of the store shows that it was reused.
 * @evidence contracts/testing.md#execution-ownership An in-process unit over a store of its own; the bundle reader is released in finally, and no compiler runs.
 */
export function test_a_reused_build_scans_its_provenance_once(): void {
  const ledger = new TestFailureLedger();
  for (const bundle of [true, false])
    ledger.row(bundle ? "served from one file" : "served as files", () => {
      const root = TestProject.tmpdir("ttsx-provenance-scan-");
      const source = path.join(root, "main.ts");
      const decisions: string[] = [];
      let scans = 0;
      const run = (name: string): void => {
        const emitDir = path.join(root, name);
        const output = path.join(emitDir, "main.js");
        fs.mkdirSync(emitDir);
        const result = RuntimeBuildCache.run({
          directory: path.join(root, "store"),
          emitDir,
          bundle,
          identity: () => "request",
          onDecision: ({ outcome, reason }) =>
            decisions.push(reason ?? outcome),
          admit: (record, previous) => {
            // Only a stored record names the directory of another run.
            if (previous !== emitDir)
              record.emittedSources = new Proxy(record.emittedSources!, {
                ownKeys: (entries) => {
                  scans++;
                  return Reflect.ownKeys(entries);
                },
              });
            return true;
          },
          replay: () => undefined,
          build: () => {
            fs.writeFileSync(output, name);
            return {
              status: 0,
              stdout: "",
              stderr: "",
              diagnostics: [],
              emittedSources: { [output]: [source] },
              compilerObservations: {},
            };
          },
        });
        assert.deepEqual(result.emittedSources, { [output]: [source] });
      };
      try {
        run("first");
        run("second");
      } finally {
        RuntimeEmitBundle.release();
      }
      assert.deepEqual(decisions, ["document-missing", "recorded", "reused"]);
      assert.equal(scans, 1);
    });
  ledger.throwIfFailed("a reused build scanned its record again");
}

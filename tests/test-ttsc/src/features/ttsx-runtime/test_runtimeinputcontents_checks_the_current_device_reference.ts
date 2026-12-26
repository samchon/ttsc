import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { RuntimeInputContents } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import type { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a stored hash requires a current device reference (#3143).
 *
 * 1. Publish a file once under a later reference and reuse its hash.
 * 2. Supply an equal or absent reference. Require one read per session.
 * 3. Restore the later reference and check partial and complete closure.
 *
 * @evidence contracts/testing.md#behavioral-verification The session reads a real file. A supplied codec counts the bytes requested and a store getter counts ledger lookups.
 * @evidence contracts/testing.md#independent-expectations Only a reference strictly beyond both file stamps can prove a warm hit.
 * @evidence contracts/testing.md#distinguishing-cases Shared and project records, an equal or missing reference, duplicate paths and an empty complete selection have different reuse rules.
 * @evidence contracts/testing.md#execution-ownership A private file supplies both stamps. The test supplies the reference without waiting for time to pass.
 */
export function test_runtimeinputcontents_checks_the_current_device_reference(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-stamps-"));
  const subject = path.join(root, "tsconfig.json");
  const source = path.join(root, "main.ts");
  fs.writeFileSync(source, "export {};");
  const { dev, mtimeNs, ctimeNs } = fs.statSync(source, { bigint: true });
  const stamp = mtimeNs > ctimeNs ? mtimeNs : ctimeNs;
  for (const shared of [undefined, root]) {
    const capture = (
      reference: bigint | undefined,
      expected: number,
      empty = false,
    ): void => {
      let reads = 0;
      let lookups = 0;
      const store: PluginContentIdentities.Store = {
        get root() {
          lookups++;
          return path.join(root, "cache");
        },
        references: new Map(reference === undefined ? [] : [[dev, reference]]),
        listings: new Set(),
        version: "fixture",
      };
      const session = RuntimeInputContents.open(
        subject,
        store,
        {
          name: "counted",
          digest: (bytes) => {
            reads++;
            return crypto.createHash("sha256").update(bytes).digest("hex");
          },
        },
        false,
        shared,
      );
      if (!empty) {
        const rows = session.observe([source, source]);
        assert.deepEqual(rows[0], rows[1]);
      }
      session.close(empty);
      assert.equal(reads, expected, "current reference must prove reuse");
      if (reference === undefined || reference === stamp)
        assert.equal(lookups, 0);
    };
    capture(stamp + 1n, 1);
    capture(stamp + 1n, 0);
    capture(stamp, 1);
    capture(undefined, 1);
    capture(stamp + 1n, 0);
    capture(stamp + 1n, 0, true);
    capture(stamp + 1n, shared === undefined ? 1 : 0);
  }
}

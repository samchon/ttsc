import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that changing a plugin's read set preserves the earlier park.
 *
 * The same MODE value can select more than one stored build (#3520).
 *
 * 1. Park a build that reads MODE and then one that also reads EXTRA.
 * 2. Undo the edit and require the original bytes without a third build.
 * 3. Replace only the first variant and reuse the second again.
 *
 * @evidence contracts/testing.md#behavioral-verification RuntimeBuildCache reads and moves real parks. A source file determines the producer's reads and the replay decision.
 * @evidence contracts/testing.md#independent-expectations Both variable values stay fixed. Undoing the source edit selects the earlier result. A second edit with the same read set replaces it.
 * @evidence contracts/testing.md#distinguishing-cases Existing tests change MODE when the read set grows. This case keeps MODE fixed and also starts from a build without reads.
 * @evidence contracts/testing.md#execution-ownership The named unit owns each temporary store and its in-process producer. No plugin or compiler process starts.
 */
export function test_runtimebuildcache_keeps_parked_environment_read_sets(): void {
  for (const initial of [["MODE"], []]) {
    const root = TestProject.tmpdir("ttsx-read-sets-");
    const source = path.join(root, "main.ts");
    const read = () => fs.readFileSync(source, "utf8");
    const env: Record<string, string> = { MODE: "on", EXTRA: "enabled" };
    const builds: string[] = [];
    let sequence = 0;
    const request = (text: string, count: number) => {
      fs.writeFileSync(source, text);
      const emitDir = path.join(root, String(++sequence));
      const output = path.join(emitDir, "main.js");
      fs.mkdirSync(emitDir);
      let pending: RuntimeBuildCache.Publication | undefined;
      RuntimeBuildCache.run({
        directory: path.join(root, "store"),
        emitDir,
        identity: () => "shared",
        environmentValue: (name) => env[name],
        admit: (result) =>
          Object.entries(result.environmentInputs ?? {}).every(
            ([name, value]) => env[name] === value,
          ),
        replay: (result) => (result.stdout === read() ? undefined : source),
        recordParked: (result) => result,
        defer: (job) => (pending = job),
        build: () => {
          const input = read();
          const names = input === "extended" ? ["MODE", "EXTRA"] : initial;
          builds.push(input);
          fs.writeFileSync(output, input, { flag: "wx" });
          return {
            status: 0,
            stdout: input,
            stderr: "",
            diagnostics: [],
            compilerObservations: {},
            environmentInputs: Object.fromEntries(
              names.map((name) => [name, env[name]!]),
            ),
            emittedSources: { [output]: [source] },
          };
        },
      });
      assert.ok(pending);
      assert.equal(fs.readFileSync(output, "utf8"), text);
      pending.park();
      assert.equal(builds.length, count, "recompiled a parked read set");
    };
    request("original", 1);
    request("extended", 2);
    request("original", 2);
    request("replacement", 3);
    request("extended", 3);
    request("original", 4);
    request("extended", 4);
  }
}

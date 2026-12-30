import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies publication repairs a corrupt set of environment names. An existing
 * file once blocked registration even when lookup could never use it (#3328).
 *
 * 1. Publish or park a build that reads MODE and damage its registration.
 * 2. Request it twice and require just one rebuild with no unrelated reads.
 * 3. Interleave two publishers repairing the same set for different values.
 * 4. Withdraw managed write access and replace a registration with a directory.
 * 5. Add a foreign file, empty the folder of sets and replace it with a file. Only
 *    a folder that can be written serves the second request.
 *
 * @evidence contracts/testing.md#behavioral-verification Real store requests publish, park and reuse scripts. The environment callback records every variable lookup and the test checks the repaired file.
 * @evidence contracts/testing.md#independent-expectations Only MODE influences the produced text. Each producer writes its own number so another rebuild changes the answer.
 * @evidence contracts/testing.md#distinguishing-cases Broken JSON and another valid set share the original address. Interleaving checks value isolation. Refused ownership and a directory protect entries from repair.
 * @evidence contracts/testing.md#execution-ownership The unit uses one temporary root and in-process producers and completes every park before returning.
 */
export function test_runtimebuildcache_repairs_environment_registrations(): void {
  const root = TestProject.tmpdir("ttsx-environment-repair-");
  let sequence = 0;
  for (const park of [false, true])
    for (const damage of ["{", '["OTHER"]']) {
      const directory = path.join(root, `store-${++sequence}`);
      const variables = new Set<string>();
      let builds = 0;
      let refused: string | undefined;
      const request = (mode: string, duringBuild?: () => void): string => {
        const emitDir = path.join(root, `run-${++sequence}`);
        const output = path.join(emitDir, "main.js");
        fs.mkdirSync(emitDir);
        let publication: RuntimeBuildCache.Publication | undefined;
        RuntimeBuildCache.run({
          directory,
          emitDir,
          canChange: park ? undefined : (target) => target !== refused,
          identity: () => "build",
          environmentValue: (name) => {
            variables.add(name);
            return name === "MODE" ? mode : undefined;
          },
          admit: (result) => result.environmentInputs?.MODE === mode,
          replay: () => undefined,
          defer: park ? (value) => (publication = value) : undefined,
          recordParked: (result) => result,
          build: () => {
            fs.writeFileSync(output, `${mode} ${++builds}`);
            duringBuild?.();
            return {
              status: 0,
              stdout: "",
              stderr: "",
              diagnostics: [],
              compilerObservations: {},
              emittedSources: { [output]: [path.join(root, "main.ts")] },
              environmentInputs: { MODE: mode },
            };
          },
        });
        const text = fs.readFileSync(output, "utf8");
        publication?.park();
        return text;
      };
      assert.equal(request("on"), "on 1");
      const sets = path.join(
        directory,
        fs
          .readdirSync(directory)
          .find((name) => name.endsWith(".environment"))!,
      );
      const file = path.join(sets, fs.readdirSync(sets)[0]!);
      fs.writeFileSync(file, damage);
      assert.equal(request("on"), "on 2");
      const reused = request("on");
      assert.equal(builds, 2, "the repaired set must serve the next request");
      assert.equal(reused, "on 2");
      assert.deepEqual([...variables], ["MODE"]);
      assert.equal(fs.readFileSync(file, "utf8"), '["MODE"]');

      fs.writeFileSync(file, damage);
      const outer = request("on", () => {
        assert.equal(request("off"), "off 4");
      });
      assert.equal(outer, "on 3");
      assert.equal(request("off"), "off 4");
      assert.equal(request("on"), "on 3");
      assert.deepEqual(fs.readdirSync(sets), [path.basename(file)]);

      fs.writeFileSync(file, damage);
      if (!park) {
        request("on", () => {
          refused = sets;
        });
        assert.equal(fs.readFileSync(file, "utf8"), damage);
        refused = undefined;
      }
      request("on", () => {
        fs.unlinkSync(file);
        fs.mkdirSync(file);
        fs.writeFileSync(path.join(file, "keep"), "untouched");
      });
      assert.equal(
        fs.readFileSync(path.join(file, "keep"), "utf8"),
        "untouched",
      );

      // A set folder that names no variable leaves the build without a name.
      const occupied = builds;
      fs.writeFileSync(path.join(sets, "notes.txt"), "kept");
      request("on");
      assert.equal(builds, occupied + 1, "a folder registered a variable");
      assert.equal(
        fs.readFileSync(path.join(sets, "notes.txt"), "utf8"),
        "kept",
      );
      fs.rmSync(sets, { recursive: true });
      fs.mkdirSync(sets);
      request("on");
      request("on");
      assert.equal(builds, occupied + 2, "an empty folder is filled once");
      fs.rmSync(sets, { recursive: true });
      fs.writeFileSync(sets, "kept");
      request("on");
      request("on");
      assert.equal(builds, occupied + 4, "a file registered a variable");
      assert.equal(fs.readFileSync(sets, "utf8"), "kept");
    }
}

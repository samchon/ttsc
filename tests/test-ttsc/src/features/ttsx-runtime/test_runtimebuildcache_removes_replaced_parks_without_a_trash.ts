import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a replaced parked build leaves its store, even where the store
 * cannot have a trash folder.
 *
 * A replaced build is moved to the trash, whose removal the process does later.
 * A build that stays behind instead occupies the store until the store is
 * pruned, and each new build adds another one.
 *
 * 1. Park a build in a store with and without a file in place of its trash.
 * 2. In a project's own store, put an older copy beside it and adopt the newer.
 * 3. In a managed store, move the input so that a new build replaces it.
 * 4. Require only the build in use, and the bytes of the blocking file.
 *
 * @evidence contracts/testing.md#behavioral-verification The production cache parks, adopts and replaces real folders, and the store is listed afterwards.
 * @evidence contracts/testing.md#independent-expectations The producer numbers its builds, so the remaining script names its build. The blocking file holds a text of this test.
 * @evidence contracts/testing.md#distinguishing-cases A free trash receives the folder, and a blocked one forces its removal. Both kinds of store take their own path to it.
 * @evidence contracts/testing.md#execution-ownership A unit over private folders that starts no process.
 */
export function test_runtimebuildcache_removes_replaced_parks_without_a_trash(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsx-no-trash-"));
  let sequence = 0;
  for (const managed of [false, true])
    for (const blocked of [false, true]) {
      const name = `${managed ? "managed" : "own"}, ${blocked ? "blocked" : "free"}`;
      const home = path.join(root, String(++sequence));
      const store = path.join(home, "runtime-builds");
      const trash = path.join(store, ".trash");
      let builds = 0;
      const request = (moved: boolean) => {
        const runDir = path.join(home, "project", String(++sequence));
        const emitDir = path.join(runDir, "fs", "emit");
        const output = path.join(emitDir, "main.js");
        fs.mkdirSync(emitDir, { recursive: true });
        let publication: RuntimeBuildCache.Publication | undefined;
        RuntimeBuildCache.run({
          directory: store,
          canChange: managed ? () => true : undefined,
          runDir,
          emitDir,
          identity: () => "request",
          admit: () => true,
          replay: (_result, original) =>
            moved && original !== emitDir ? "changed.ts" : undefined,
          recordParked: (parked) => parked,
          defer: (pending) => (publication = pending),
          build: () => {
            fs.writeFileSync(output, `build ${++builds}`);
            return {
              status: 0,
              stdout: "",
              stderr: "",
              diagnostics: [],
              compilerObservations: {},
              emittedSources: { [output]: [path.join(root, "main.ts")] },
            };
          },
        });
        assert.ok(publication);
        return { publication, text: fs.readFileSync(output, "utf8") };
      };
      request(false).publication.park();
      const pending = path.join(
        store,
        fs.readdirSync(store).find((entry) => entry.endsWith(".pending"))!,
      );
      const [first] = fs.readdirSync(pending);
      assert.ok(first);
      if (blocked) fs.writeFileSync(trash, "occupied");
      if (managed) {
        const next = request(true);
        assert.equal(next.text, "build 2", name);
        next.publication.park();
        const remaining = fs.readdirSync(pending);
        assert.equal(remaining.length, 1, name);
        assert.equal(
          fs.readFileSync(
            path.join(pending, remaining[0]!, "outputs", "main.js"),
            "utf8",
          ),
          "build 2",
          name,
        );
      } else {
        // Newer names sort after older ones.
        fs.cpSync(path.join(pending, first), path.join(pending, "0-older"), {
          recursive: true,
        });
        const next = request(false);
        next.publication.abandon();
        assert.equal(next.text, "build 1", name);
        assert.deepEqual(fs.readdirSync(pending), [], name);
      }
      if (blocked) assert.equal(fs.readFileSync(trash, "utf8"), "occupied");
      else assert.equal(fs.readdirSync(trash).length, 1, name);
    }
}

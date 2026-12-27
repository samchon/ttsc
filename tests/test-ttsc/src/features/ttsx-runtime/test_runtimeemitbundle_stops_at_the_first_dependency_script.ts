import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { DependencyBuildGeneration } from "../../../../../packages/ttsc/src/launcher/internal/runtime/DependencyBuildGeneration";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies that dependency presence needs only the first script in a validated
 * bundle, while the full inventory still includes JSX (#3213).
 *
 * 1. Restore each archive with a counter on its inspected key iterator.
 * 2. Ask for a dependency script after the complete body has been verified.
 * 3. Count the validated iterator's visits and request the sorted inventory.
 *
 * @evidence contracts/testing.md#behavioral-verification The dependency check reads an actual restored bundle. Hard links retain the inspected iterator. Copies validate their own index, so a separate predicate counts visits on either route.
 * @evidence contracts/testing.md#independent-expectations Each case specifies its first matching position and the inventory in protocol order.
 * @evidence contracts/testing.md#distinguishing-cases Sorting all names visits the tail. Accepting JSX stops too early. Independent copies cannot reuse the original iterator.
 * @evidence contracts/testing.md#execution-ownership Temporary archives and an iterator over the supplied index belong to this unit. Release closes bundle readers.
 */
export function test_runtimeemitbundle_stops_at_the_first_dependency_script(): void {
  function check(names: string[], first: number, inventory: string[]): void {
    const root = TestProject.tmpdir("ttsx-script-");
    const file = path.join(root, "document");
    const run = path.join(root, "run");
    fs.mkdirSync(run);
    const outputs = names.map((name): [string, Buffer] => [
      name,
      Buffer.from("0"),
    ]);
    assert.ok(RuntimeEmitBundle.archive(file, outputs, "owner"));
    const inspected = RuntimeEmitBundle.inspect(file);
    let visited = 0;
    const rows = new Proxy(inspected.index.rows, {
      get(target, key) {
        if (key === "keys")
          return function* () {
            for (const name of target.keys()) {
              ++visited;
              yield name;
            }
          };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      },
    });
    try {
      const index = { ...inspected.index, rows };
      assert.ok(RuntimeEmitBundle.restore(file, run, { ...inspected, index }));
      const artifact = fs.statSync(path.join(run, RuntimeEmitBundle.filename), {
        bigint: true,
      });
      const shared = artifact.dev === index.dev && artifact.ino === index.ino;
      visited = 0;
      assert.equal(
        DependencyBuildGeneration.emittedAnything(run, true),
        first >= 0,
      );
      const count = first < 0 ? names.length : first + 1;
      assert.equal(
        visited,
        shared ? count : 0,
        "dependency presence walked past the first script",
      );
      const bundle = RuntimeEmitBundle.shared(run)!;
      const seen: string[] = [];
      assert.equal(
        bundle.someOutput((name) => {
          seen.push(name);
          return name === names[first];
        }),
        first >= 0,
      );
      assert.deepEqual(seen, names.slice(0, count));
      assert.deepEqual(bundle.outputs(), inventory);
    } finally {
      RuntimeEmitBundle.release();
    }
  }
  check(["z.js", "a.js", "x.js.map"], 0, ["a.js", "z.js"]);
  check(["a.jsx", path.join("lib", "b.MJS"), "c.cjs"], 1, [
    "a.jsx",
    "c.cjs",
    "lib/b.MJS",
  ]);
  check(["a.map", "b.CJS"], 1, ["b.CJS"]);
  check(["a.jsx", "b.d.ts"], -1, ["a.jsx"]);
  check([], -1, []);
}

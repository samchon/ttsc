import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import type { TtscEnvelopeDerivation } from "../../../../../packages/unplugin/src/core/transform/envelope/TtscEnvelopeDerivation";
import { derivationIdentity } from "../../../../../packages/unplugin/src/core/transform/envelope/derivationIdentity";
import { deriveWatchInputs } from "../../../../../packages/unplugin/src/core/transform/envelope/deriveWatchInputs";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { createHostPathIdentityContext } from "../../../../../packages/unplugin/src/core/transform/filesystem/createHostPathIdentityContext";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a resolution candidate repeated by every importer of a closure costs
 * no path work after its first occurrence in one watch derivation.
 *
 * Each importer records the same module-resolution probes for a shared import,
 * so an app's candidate list repeats each spelling once per importer. In the
 * samchon/ttsc#1917 repro, 45,000 occurrences per delivered module named 6,400
 * spellings. The props getter counts each read of the scratch root, one per
 * scratch-tree check, without replacing `node:path`.
 *
 * 1. Author eight modules and one candidate list: absent probes, a directory link
 *    alias with its target, and a probe inside the scratch tree.
 * 2. Derive the entry's watch inputs with every module listing the candidates,
 *    then with only the entry listing them.
 * 3. Compare both outputs with the expected inputs, and their scratch-root reads
 *    with each other.
 *
 * @evidence contracts/testing.md#behavioral-verification Two deriveWatchInputs calls over literal envelopes return the seven reached modules and the eight candidate spellings outside the scratch tree, and must read the supplied scratch root equally often whether one or all eight importers list the candidates.
 * @evidence contracts/testing.md#independent-expectations The expected list is enumerated from the fixture: graph targets plus every candidate spelling outside the scratch tree, each once. Equal reads follow from deduplication: a repeated occurrence cannot change the result, so it needs no scratch check. Oracle limit: the native resolution of a repeated candidate is not observable without replacing `node:path`, and a derivation that read the scratch root outside its per-input check would leave only the output assertions.
 * @evidence contracts/testing.md#distinguishing-cases The scratch-tree probe never enters the seen spellings, so its repeats separate skipping a repeated input from only moving the seen-spelling check ahead; it must still be excluded. The link alias and its target share a physical identity and must both stay, which rejects physical deduplication of lexical inputs. The per-delivery realpath bound belongs to test_transformttsc_bounds_watch_derivation_probes_per_module.
 * @evidence contracts/testing.md#execution-ownership Unit test: the source-only runner calls deriveWatchInputs by direct import over a small temporary corpus with one directory link; no compiler, plugin, watcher or host runs.
 */
export function test_watch_derivation_checks_each_distinct_resolution_candidate_once(): void {
  const root = TestProject.tmpdir("ttsc-watch-candidate-repeats-");
  const main = "src/main.ts";
  const siblings = Array.from(
    { length: 7 },
    (_, index) => `src/sibling${index}.ts`,
  );
  const modules = [main, ...siblings];
  const target = "node_modules/.pnpm/dep@1.0.0/node_modules/dep";
  TestProject.writeFiles(root, {
    ...Object.fromEntries(modules.map((file) => [file, "export {};\n"])),
    [`${target}/index.d.ts`]: "export {};\n",
  });
  fs.symlinkSync(
    path.join(root, target),
    path.join(root, "node_modules", "dep"),
    process.platform === "win32" ? "junction" : "dir",
  );
  const scratch = path.join(root, "scratch");
  const kept = [
    ...["ts", "tsx", "d.ts", "cts", "cjs", "js"].map(
      (extension) => `node_modules/typia.${extension}`,
    ),
    "node_modules/dep/index.d.ts",
    `${target}/index.d.ts`,
  ];
  const candidates = [...kept, "scratch/tsconfig.json"];
  const entry = path.join(root, main);
  const derive = (importers: string[]) => {
    const result: ITtscCompilerTransformation.ISuccess = {
      type: "success",
      typescript: Object.fromEntries(
        modules.map((file) => [file, "export {};\n"]),
      ),
      graph: {
        edges: { [main]: siblings },
        globals: [],
        configs: [],
        candidates: Object.fromEntries(
          importers.map((file) => [file, candidates]),
        ),
      },
    };
    const identityContext = createHostPathIdentityContext(
      DEFAULT_FILESYSTEM_OPERATIONS,
    );
    const state: TtscEnvelopeDerivation = {
      identityContext,
      identities: new Map(),
      selection: {},
      project: { physical: identityContext.resolve(root).path, spelling: root },
      watchInputs: new Map(),
    };
    let reads = 0;
    const inputs = deriveWatchInputs(
      state,
      {
        file: entry,
        projectRoot: root,
        result,
        get scratchDirectory() {
          ++reads;
          return scratch;
        },
      },
      derivationIdentity(state, entry),
    );
    return { inputs, reads };
  };

  // 1-2. Every importer lists the candidates, then only the entry does.
  const repeated = derive(modules);
  const single = derive([main]);

  // 3. Same inputs, and repeats cost no scratch check.
  const expected = [...siblings, ...kept]
    .map((file) => path.join(root, file))
    .sort();
  assert.deepEqual([...repeated.inputs].sort(), expected);
  assert.deepEqual(repeated.inputs, single.inputs);
  assert.equal(
    repeated.reads,
    single.reads,
    `7 repeated candidate lists read the scratch root ${repeated.reads - single.reads} more times`,
  );
}

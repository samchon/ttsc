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
 * Verifies repeated watch paths need one scratch check per normalized spelling.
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
 *    including a workspace key for the same scratch path with a dot segment.
 * 3. Repeat with only the entry's candidates and without that workspace key.
 *    Compare the ordered outputs and scratch-root reads.
 *
 * @evidence contracts/testing.md#behavioral-verification Two deriveWatchInputs calls return the same ordered graph targets, candidates and independent workspace key. The second call omits seven candidate lists and a workspace spelling of the scratch probe. Both calls must read the scratch root equally often.
 * @evidence contracts/testing.md#independent-expectations The fixture lists the graph targets in recorded order, the candidates outside scratch in input order and the workspace key as supplied. A dot segment leaves its path unchanged, so the second scratch spelling needs no second containment check. Reads count containment checks under the current scratch access pattern and do not measure path.resolve calls.
 * @evidence contracts/testing.md#distinguishing-cases The rejected scratch candidate repeats across importers and as a workspace key. Rechecking it under another raw spelling fails the read bound. The link and its target both survive, while the workspace form of a kept candidate is deduplicated. An independent workspace key preserves its original spelling. The per-delivery realpath bound belongs to test_transformttsc_bounds_watch_derivation_probes_per_module.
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
  const workspaceKey = [root, ".", "go.work"].join(path.sep);
  const candidateKey = [root, ".", kept[0]].join(path.sep);
  const scratchKey = [scratch, ".", "tsconfig.json"].join(path.sep);
  const derive = (importers: string[], workspaceKeys: string[]) => {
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
      workspaceInputs: Object.fromEntries(
        workspaceKeys.map((key) => [key, { entries: [] }]),
      ),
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

  const repeated = derive(modules, [workspaceKey, candidateKey, scratchKey]);
  const single = derive([main], [workspaceKey, candidateKey]);

  // 3. Same inputs, and repeats cost no scratch check.
  const expected = [
    ...[...siblings, ...kept].map((file) => path.join(root, file)),
    workspaceKey,
  ];
  assert.deepEqual(repeated.inputs, expected);
  assert.deepEqual(repeated.inputs, single.inputs);
  assert.equal(
    repeated.reads,
    single.reads,
    "Repeated spellings should need no additional scratch checks",
  );
}

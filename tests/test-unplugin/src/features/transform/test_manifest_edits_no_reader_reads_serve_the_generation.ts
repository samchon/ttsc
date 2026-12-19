import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";
import {
  compilerInputTextHash,
  packageManifestProjection,
} from "ttsc/internal/compiler-input";

import { loadProjectPlugins } from "../../../../../packages/ttsc/src/plugin/internal/load/loadProjectPlugins";
import { resolveOptions } from "../../../../../packages/unplugin/src/core/options/resolveOptions";
import { createTransformCacheKey } from "../../../../../packages/unplugin/src/core/transform/cache/createTransformCacheKey";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { resetTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/resetTtscTransformCache";
import { resultFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/resultFilesystem";
import { selectCachedGenerationAction } from "../../../../../packages/unplugin/src/core/transform/cache/selectCachedGenerationAction";
import { selectExternalInputPaths } from "../../../../../packages/unplugin/src/core/transform/envelope/selectExternalInputPaths";
import { captureExternalInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/validation/captureExternalInputSnapshot";
import { TestProject } from "../../../../utils/src/TestProject";
import { observeValidationUnitGeneration } from "../../internal/transform-project-cache/observeValidationUnitGeneration";

/**
 * Verifies a generation is served after an edit to a `package.json` member none
 * of its readers reads, and captured again after an edit to a member one of
 * them reads.
 *
 * The project manifest enters a generation through two readers: plugin
 * discovery, which reads its dependency maps and resolution members, and the
 * compiler, which reads it as package metadata while resolving a bare import.
 * Both proved it by its whole text, so editing `description` or `scripts`
 * compiled the whole project again on the next delivery.
 *
 * 1. Load the project's plugins with the actual loader, which finds none, and
 *    build two envelopes from its host inputs: one whose manifest only
 *    discovery read, and one whose graph also records the compiler's read of it
 *    as package metadata under 7.1.
 * 2. Edit `description`, then `scripts`: the actual admission selector serves both
 *    generations.
 * 3. Edit `devDependencies`, which only discovery reads: both are captured. Edit
 *    `peerDependencies`, which only the compiler reads: only the generation
 *    whose compiler read the manifest is captured.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual plugin loader records the discovery proof of a real manifest, and the actual admission selector judges real edits of it on disk against that proof and the compiler read beside it.
 * @evidence contracts/testing.md#independent-expectations Which members each reader reads is written literally from the discovery code and the compiler's 7.1 manifest decoder; each expectation is a literal serve or capture.
 * @evidence contracts/testing.md#distinguishing-cases Unread members serve, a member only discovery reads captures both, and a member only the compiler reads captures only the generation the compiler read the manifest for, so each reader's proof is exercised alone and beside the other.
 * @evidence contracts/testing.md#execution-ownership Unit test: the loader runs in process on a project without plugins, so no descriptor is evaluated and nothing is built; the compiler's read is a prepared graph record and no compiler, watcher or host runs. Each cache is reset in finally.
 */
export function test_manifest_edits_no_reader_reads_serve_the_generation(): void {
  const manifest = {
    name: "app",
    version: "1.0.0",
    description: "an application",
    scripts: { build: "vite build" },
  };
  const source = 'export { dep } from "dep";\n';
  // The loader names inputs under the project's physical root, which a linked
  // or short-name temporary directory (macOS /var, a Windows 8.3 TEMP) spells
  // differently.
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "tsconfig.json": '{"include":["src"]}',
      "package.json": JSON.stringify(manifest, null, 2),
      "src/mod0.ts": source,
      "node_modules/dep/package.json": '{"name":"dep","types":"index.d.ts"}',
      "node_modules/dep/index.d.ts": "export declare const dep: number;\n",
    }),
  );
  const tsconfig = path.join(root, "tsconfig.json");
  const file = path.join(root, "src", "mod0.ts");
  const manifestFile = path.join(root, "package.json");
  const original = fs.readFileSync(manifestFile);
  const loaded = loadProjectPlugins({ binary: "", tsconfig });
  assert.deepEqual(loaded.nativePlugins, []);
  assert.ok(loaded.hostInputs.includes(manifestFile));

  const discovered: ITtscCompilerTransformation.ISuccess = {
    type: "success",
    typescript: { "src/mod0.ts": source },
    hostInputs: loaded.hostInputs,
    hostInputHashes: loaded.hostInputHashes,
    hostInputRealpaths: loaded.hostInputRealpaths,
    ...(loaded.discoveryManifestProjections === undefined
      ? {}
      : { discoveryManifestProjections: loaded.discoveryManifestProjections }),
  };
  const compiled: ITtscCompilerTransformation.ISuccess = {
    ...discovered,
    graph: {
      edges: { "src/mod0.ts": [] },
      configs: [],
      globals: [],
      candidates: { "src/mod0.ts": ["package.json"] },
      inputObservations: {
        "package.json": {
          readFile: {
            hash: compilerInputTextHash(original),
            manifestProjection: packageManifestProjection(original, "7.1"),
            ok: true,
          },
          realpath: { ok: true, path: fs.realpathSync.native(manifestFile) },
        },
      },
    },
  };
  const options = resolveOptions({});
  const key = createTransformCacheKey({
    aliasPaths: {},
    compilerOptions: options.compilerOptions,
    plugins: options.plugins,
    tsconfig,
  });
  const generations = [
    ["discovery", discovered],
    ["discovery and the compiler", compiled],
  ] as const;
  const action = (result: ITtscCompilerTransformation.ISuccess) => {
    fs.writeFileSync(manifestFile, original);
    const cached = observeValidationUnitGeneration(root, result);
    // The generation's own snapshot of its inputs outside the project walk.
    const selected = selectExternalInputPaths({
      filesystem: resultFilesystem(result),
      membershipPolicy: cached.membershipPolicy,
      projectRoot: root,
      result,
    });
    const snapshot = captureExternalInputSnapshot(cached, selected, undefined);
    assert.equal(snapshot.complete, true);
    cached.externalInputPaths = selected;
    cached.externalInputHashes = snapshot.hashes;
    cached.externalInputObservations = snapshot.observations;
    cached.externalInputRealpaths = snapshot.realpaths;
    return (change: Record<string, unknown>) => {
      fs.writeFileSync(
        manifestFile,
        JSON.stringify({ ...manifest, ...change }, null, 2),
      );
      const cache = createTtscTransformCache();
      try {
        const generation = Promise.resolve(cached);
        cache.set(key, generation);
        return selectCachedGenerationAction({
          environment: {},
          cache,
          cached,
          generation,
          key,
          epoch: undefined,
          file,
          source,
        });
      } finally {
        resetTtscTransformCache(cache);
        fs.writeFileSync(manifestFile, original);
      }
    };
  };
  for (const [label, result] of generations) {
    const judge = action(result);
    for (const change of [
      { description: "edited" },
      { scripts: { build: "vite build --mode production" } },
    ])
      assert.equal(
        judge(change),
        "serve",
        `${label}: ${Object.keys(change)[0]} is read by no reader`,
      );
    assert.equal(
      judge({ devDependencies: { "left-pad": "1.0.0" } }),
      "capture",
      `${label}: discovery reads devDependencies`,
    );
    assert.equal(
      judge({ typescript: { contentMapper: "./mapper.js" } }),
      result === compiled ? "capture" : "serve",
      `${label}: TypeScript 7.1 reads the content mapper`,
    );
    assert.equal(
      judge({ peerDependencies: { dep: "^1.0.0" } }),
      result === compiled ? "capture" : "serve",
      `${label}: only the compiler reads peerDependencies`,
    );
  }
}

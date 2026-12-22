import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeManifestRegistry } from "../../../../../packages/ttsc/src/launcher/internal/runtime/RuntimeManifestRegistry";

/**
 * Verifies build-local source ownership when two registered outputs overlap.
 *
 * 1. Register two builds that emitted a shared source and distinct roots, refuse
 *    each malformed description of them, and change the caller's record after.
 * 2. Select the second root and query both shared and first-build sources.
 * 3. Qualify a competing build and confirm prepared root precedence.
 *
 * @evidence contracts/testing.md#behavioral-verification The runtime manifest registry creates real ownership indexes from two recorded outputs. The selected result answers local source membership for relative import resolution.
 * @evidence contracts/testing.md#independent-expectations The authored observations assign the shared source to both builds and the first source only to the first build.
 * @evidence contracts/testing.md#distinguishing-cases A shared source belongs to both builds, uses registration order by default and can move to the second in a qualified query. Rejection of every dependency build yields no emit. A prepared root retains precedence over the filter. Each malformed field alone is refused beside the same record that registers, and an edit of that record afterwards moves no ownership.
 * @evidence contracts/testing.md#execution-ownership The ttsc unit runner owns both manifest snapshots and their private temporary files. No compiler or interactive runtime process participates.
 */
export function test_runtime_entry_emit_keeps_its_own_source_ownership(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-manifest-owners-"));
  const write = (file: string, content: string) => {
    const target = path.join(root, file);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, content);
    return fs.realpathSync.native(target);
  };
  try {
    const shared = write("shared.ts", "export const shared = 7;");
    const first = write("first/main.ts", "export const first = 1;");
    const second = write("second/main.ts", "export const second = 2;");
    for (const [name, source] of [
      ["first", first],
      ["second", second],
    ] as const) {
      const entryFile = write(`${name}/emit/main.js`, '"use strict";');
      const emittedShared = write(
        `${name}/emit/shared.js`,
        "exports.shared = 7;",
      );
      const owners = [source];
      const outputs = ["main.js", "shared.js"];
      const manifest = {
        projectRoot: path.dirname(source),
        rootDir: root,
        emitDir: path.dirname(entryFile),
        depCacheDir: path.join(root, "cache"),
        entrySource: source,
        entryFile,
        emittedSources: { [entryFile]: owners, [emittedShared]: [shared] },
        outputs,
      };
      const known = RuntimeManifestRegistry.runtimeManifests();
      for (const change of [
        { projectRoot: undefined },
        { rootDir: 1 },
        { emitDir: undefined },
        { depCacheDir: undefined },
        { entrySource: 1 },
        { entryFile: 1 },
        { orphanCacheDir: 1 },
        { runDir: 1 },
        { runDir: "run" },
        { tsconfig: 1 },
        { tsconfig: "tsconfig.json" },
        { outputs: "main.js" },
        { outputs: [1] },
        { systemProjectRoots: [1] },
        { systemProjectRoots: ["project"] },
        { moduleOptions: null },
        { moduleOptions: [] },
        { moduleOptions: { module: 1 } },
        { moduleOptions: { target: 1 } },
        { plugins: true },
        { bundledOutputs: false },
        { emittedSources: undefined },
        { emittedSources: [] },
        { emittedSources: { "main.js": [source] } },
        { emittedSources: { [entryFile]: ["main.ts"] } },
      ])
        assert.throws(
          () =>
            RuntimeManifestRegistry.registerManifest({
              ...manifest,
              ...change,
            } as never),
          /invalid runtime manifest metadata/,
          JSON.stringify(change),
        );
      assert.equal(RuntimeManifestRegistry.runtimeManifests(), known);
      RuntimeManifestRegistry.registerManifest(manifest);
      // The caller's own record says nothing about the admitted build any more.
      owners[0] = shared;
      outputs.length = 0;
      manifest.entrySource = shared;
    }
    const actual = RuntimeManifestRegistry.findEntryEmit(second);
    assert.ok(actual);
    assert.equal(actual.manifest.entrySource, second);
    assert.equal(actual.containsSource(shared), true);
    assert.equal(actual.containsSource(first), false);
    assert.equal(
      RuntimeManifestRegistry.findEntryEmit(shared)?.manifest.entrySource,
      first,
    );
    assert.equal(
      RuntimeManifestRegistry.findEntryEmit(
        shared,
        (manifest) => manifest.entrySource === second,
      )?.manifest.entrySource,
      second,
    );
    assert.equal(
      RuntimeManifestRegistry.findEntryEmit(shared, () => false),
      null,
    );
    assert.equal(
      RuntimeManifestRegistry.findEntryEmit(second, () => false)?.manifest
        .entrySource,
      second,
    );
  } finally {
    fs.rmSync(root, { recursive: true });
  }
}

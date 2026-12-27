import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { readDependencyCache } from "../../../../../packages/ttsc/src/launcher/internal/runtime/readDependencyCache";
import { placeRunBundle } from "../../internal/placeRunBundle";

/**
 * Verifies dependency markers select explicit bundles and refuse damaged
 * storage.
 *
 * 1. Publish a valid marked bundle and read its generation metadata.
 * 2. Check a missing range, a foreign writer and an alias of the root.
 * 3. Corrupt, remove and replace its artifact with an ordinary JavaScript file.
 * 4. Require a miss until the marker explicitly selects physical storage.
 *
 * @evidence contracts/testing.md#behavioral-verification The maintained marker reader validates a real bundle and returns misses for corrupt, missing or malformed marked storage; physical storage remains independently usable without interpreting an unrelated reserved filename.
 * @evidence contracts/testing.md#independent-expectations A literal generation id, authored JavaScript and explicit true/absent/false marker variants determine expected admission without reading the bundle format or computing its checksum.
 * @evidence contracts/testing.md#distinguishing-cases A script named by the marker is missing only from the valid bundle. A physical neighbor cannot fill it. Corrupt, missing and unmarked storage exercise the representation choice.
 * @evidence contracts/testing.md#execution-ownership The source-unit runner calls the maintained reader against an owned temporary generation with no compiler, process substitution or global environment mutation.
 */
export function test_runtimeemitbundle_dependency_markers_require_complete_storage(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-bundle-marker-")),
  );
  const generation = "1234567890abcdef1234567890abcdef";
  const emitDir = path.join(root, `gen-${generation}`);
  try {
    fs.mkdirSync(emitDir);
    const artifact = path.join(emitDir, RuntimeEmitBundle.filename);
    const metaPath = path.join(root, "meta.json");
    const meta = {
      generation,
      rootDir: root,
      moduleOptions: { module: "commonjs" },
      outputs: ["main.js"],
      emittedSources: {
        [path.join(emitDir, "main.js")]: [path.join(root, "main.ts")],
      },
    };
    const bundled = (
      emittedSources: Record<string, string[]> = meta.emittedSources,
      outputs = meta.outputs,
    ) => {
      fs.writeFileSync(
        metaPath,
        JSON.stringify({
          ...meta,
          bundledOutputs: true,
          outputs,
          emittedSources,
        }),
      );
      return readDependencyCache(root, metaPath);
    };
    placeRunBundle(emitDir, [["main.js", "exports.value = 7;"]]);
    assert.equal(bundled()?.bundledOutputs, true);

    // Keep the valid script first. A second claim still needs a range (#3496).
    const extra = path.join(emitDir, "extra.js");
    fs.writeFileSync(extra, "exports.value = 9;");
    assert.equal(
      bundled(
        { ...meta.emittedSources, [extra]: [path.join(root, "extra.ts")] },
        ["main.js", "extra.js"],
      ),
      null,
      "marker named an absent bundle output",
    );
    fs.unlinkSync(extra);
    const previous = path.join(root, "previous", "main.js");
    assert.equal(bundled({ [previous]: [path.join(root, "main.ts")] }), null);
    const alias = path.join(root, "alias");
    fs.symlinkSync(
      emitDir,
      alias,
      process.platform === "win32" ? "junction" : "dir",
    );
    const linked = path.join(alias, "main.js");
    assert.equal(
      bundled({ [linked]: [path.join(root, "main.ts")] })?.bundledOutputs,
      true,
    );
    assert.equal(bundled()?.bundledOutputs, true);
    fs.writeFileSync(artifact, "damaged");
    assert.equal(readDependencyCache(root, metaPath), null);
    fs.unlinkSync(artifact);
    fs.writeFileSync(path.join(emitDir, "main.js"), "exports.value = 8;");
    assert.equal(readDependencyCache(root, metaPath), null);
    fs.writeFileSync(
      metaPath,
      JSON.stringify({ ...meta, bundledOutputs: false }),
    );
    assert.equal(readDependencyCache(root, metaPath), null);
    fs.writeFileSync(artifact, "unrelated physical neighbor");
    fs.writeFileSync(metaPath, JSON.stringify(meta));
    const physical = readDependencyCache(root, metaPath)!;
    assert.equal(physical.emitDir, emitDir);
    assert.equal(Object.hasOwn(physical, "bundledOutputs"), false);
  } finally {
    RuntimeEmitBundle.release(emitDir);
    fs.rmSync(root, { recursive: true, force: true });
  }
}

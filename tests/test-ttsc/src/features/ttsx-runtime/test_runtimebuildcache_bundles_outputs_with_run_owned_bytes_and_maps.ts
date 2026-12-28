import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { EmitOwnershipIndex } from "../../../../../packages/ttsc/src/compiler/internal/EmitOwnershipIndex";
import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { RuntimeEmitBundle } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeEmitBundle";
import { inlineServedSourceMap } from "../../../../../packages/ttsc/src/launcher/internal/inlineServedSourceMap";

/**
 * Verifies a warm generation serves owned JS and maps without individual output
 * files and survives deletion of the persistent document that supplied it.
 *
 * Writing thousands of small files cost a warm run more than its program did.
 * One artifact replaces them, but the store may be collected while the program
 * still loads modules from it.
 *
 * 1. Publish a producer's exact JavaScript, source map and declaration bytes.
 * 2. Restore a bundled run and read its actual source-owned bytes and map.
 * 3. Delete persistent storage, and read the run's bytes again.
 *
 * @evidence contracts/testing.md#behavioral-verification The actual cache and ownership index serve JS/source-map bytes from a bundled hit while per-output files are absent; persistent deletion cannot remove the run's data.
 * @evidence contracts/testing.md#independent-expectations Authored JS text, a literal map source, native source identity and explicit producer-call counts determine expectations independently of stored key or bundle representation.
 * @evidence contracts/testing.md#distinguishing-cases Cold physical emit, warm bundle, persistent collection and missing bundled output retain separate behavior; other units cover bypass, damaged documents and artifacts, and failed publication.
 * @evidence contracts/testing.md#execution-ownership The test-ttsc runner discovers this source-unit function; portable files and maintained owners execute without a compiler or installed consumer.
 */
export function test_runtimebuildcache_bundles_outputs_with_run_owned_bytes_and_maps(): void {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-bundled-emit-"));
  try {
    const source = path.join(root, "source.ts");
    fs.writeFileSync(source, "export const value = 7;");
    const directory = path.join(root, "cache");
    const text = "exports.value = 7;\n//# sourceMappingURL=main.js.map";
    const map = JSON.stringify({
      version: 3,
      sources: [source],
      names: [],
      mappings: "AAAA",
    });
    let builds = 0;
    const run = (name: string) => {
      const emitDir = path.join(root, name);
      fs.mkdirSync(emitDir);
      const result = RuntimeBuildCache.run({
        directory,
        emitDir,
        bundle: true,
        identity: () => "stable",
        replay: () => undefined,
        admit: () => true,
        build: () => {
          builds++;
          fs.mkdirSync(path.join(emitDir, "lib"), { recursive: true });
          fs.writeFileSync(path.join(emitDir, "lib/main.js"), text);
          fs.writeFileSync(path.join(emitDir, "lib/main.js.map"), map);
          fs.writeFileSync(
            path.join(emitDir, "lib/main.d.ts"),
            "export declare const value = 7;",
          );
          return {
            status: 0,
            diagnostics: [],
            stdout: "",
            stderr: "",
            emittedSources: {
              [path.join(emitDir, "lib/main.js")]: [
                fs.realpathSync.native(source),
              ],
            },
            compilerObservations: {},
          };
        },
      });
      return { emitDir, result };
    };
    run("cold");
    const warm = run("warm");
    assert.equal(builds, 1);
    assert.equal(fs.existsSync(path.join(warm.emitDir, "lib/main.js")), false);
    assert.equal(
      fs.existsSync(path.join(warm.emitDir, "lib/main.js.map")),
      false,
    );
    assert.equal(
      fs.existsSync(path.join(warm.emitDir, "lib/main.d.ts")),
      false,
    );
    const index = new EmitOwnershipIndex({
      emitDir: warm.emitDir,
      rootDir: root,
      bundledOutputs: warm.result.bundledOutputs,
      emittedSources: warm.result.emittedSources,
      outputs: EmitOwnershipIndex.listOutputs(
        warm.emitDir,
        warm.result.bundledOutputs === true,
      ),
    });
    const emitted = index.find(source)!;
    assert.equal(index.readOutput(emitted), text);
    assert.equal(index.readOutput(emitted + ".map"), map);
    assert.equal(
      index.readOutput(path.join(warm.emitDir, "unrecorded.js")),
      null,
    );
    const inlined = inlineServedSourceMap(text, emitted, source, (file) =>
      index.readOutput(file),
    );
    assert.match(inlined, /sourceMappingURL=data:application\/json/);
    fs.rmSync(directory, { recursive: true, force: true });
    const independent = RuntimeEmitBundle.open(warm.emitDir)!;
    assert.equal(independent.read(emitted), text);
    assert.equal(
      independent.read(path.join(warm.emitDir, "lib/main.js")),
      text,
    );
    run("cold-after-collection");
    assert.equal(builds, 2);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

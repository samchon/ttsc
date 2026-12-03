import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { setTimeout } from "node:timers/promises";

import { RuntimeBuildCache } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeBuildCache";
import { RuntimeInputContents } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputContents";
import { RuntimeInputProof } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputProof";
import { PluginContentIdentities } from "../../../../../packages/ttsc/src/plugin/internal/source/PluginContentIdentities";

/**
 * Verifies a completed runtime emit is rebuilt only for a changed selected
 * input.
 *
 * 1. Publish authored bytes under a producer's recorded source and config reads.
 * 2. Request them unchanged and after an edit outside the observed inputs.
 * 3. Edit the source without changing its size or mtime, then remove and restore
 *    it.
 * 4. Compare restored bytes, producer admissions and actual proof reads.
 *
 * @evidence contracts/testing.md#behavioral-verification RuntimeBuildCache calls the actual input proof and content store over native files. The provided producer records its reads. The content codec observes actual bytes read inside the proof, separately from producer admissions.
 * @evidence contracts/testing.md#independent-expectations Literal output bytes and counts follow from the authored mutations. Node SHA-256 supplies the producer's recorded text hashes. Native metadata independently establishes the same-size restored-mtime edit.
 * @evidence contracts/testing.md#distinguishing-cases Cold, unchanged and unrelated changes contrast with a stale source, absent required input and restoration. Existing units cover corrupt storage, bypass and moving observations.
 * @evidence contracts/testing.md#execution-ownership The named test-ttsc unit uses the production cache and proof operations without a compiler, installation or product host. Every request owns a fresh output directory and content session. Finally removes the temporary root.
 */
export async function test_runtimebuildcache_replays_only_changed_source_bytes(): Promise<void> {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-build-proof-")),
  );
  try {
    const source = path.join(root, "main.ts");
    const config = path.join(root, "tsconfig.json");
    const unrelated = path.join(root, "editor.txt");
    const directory = path.join(root, "builds");
    const contentStore = path.join(root, "content");
    const original = "exports.value = 41;\n";
    const edited = "exports.value = 42;\n";
    const stamp = new Date("2020-01-01T00:00:00Z");
    const writeSource = (text: string) => {
      fs.writeFileSync(source, text);
      fs.utimesSync(source, stamp, stamp);
    };
    fs.writeFileSync(config, '{"include":["main.ts"]}\n');
    fs.writeFileSync(unrelated, "editor: before\n");
    writeSource(original);

    let builds = 0;
    let captures = 0;
    let sequence = 0;
    const request = async () => {
      // A real record can only be reused after the filesystem proves that the
      // input's last change preceded the newly minted reference.
      const stats = [source, config].flatMap((file) => {
        const observed = fs.statSync(file, {
          bigint: true,
          throwIfNoEntry: false,
        });
        return observed === undefined ? [] : [observed];
      });
      const open = () =>
        PluginContentIdentities.open({
          projectRoot: root,
          cacheDir: contentStore,
          env: process.env,
        });
      let store = open();
      const deadline = performance.now() + 2_000;
      const separable = () =>
        store !== undefined &&
        stats.every((entry) =>
          PluginContentIdentities.separable(store!.references, entry, true),
        );
      while (!separable() && performance.now() < deadline) {
        await setTimeout(10);
        store = open();
      }
      assert.ok(separable(), "the content store needs a later filesystem tick");

      const emitDir = path.join(root, `run-${++sequence}`);
      const output = path.join(emitDir, "main.js");
      fs.mkdirSync(emitDir);
      const before = builds;
      let reads = 0;
      const result = RuntimeBuildCache.run({
        directory,
        emitDir,
        capture: () => {
          ++captures;
          return undefined;
        },
        identity: () => "selected-main",
        admit: () => true,
        replay: (recorded, excluded, first) => {
          assert.ok(recorded.compilerObservations);
          const contents = RuntimeInputContents.open(config, store, {
            name: RuntimeInputProof.textCodec.name,
            digest: (bytes) => {
              ++reads;
              return RuntimeInputProof.textCodec.digest(bytes);
            },
          });
          try {
            return RuntimeInputProof.replay(
              recorded.compilerObservations,
              excluded,
              contents,
              first,
            );
          } finally {
            contents.close();
          }
        },
        build: () => {
          ++builds;
          if (!fs.existsSync(source))
            return {
              status: 1,
              diagnostics: [],
              stdout: "",
              stderr: "selected main missing",
            };
          const text = fs.readFileSync(source, "utf8");
          const observations = [
            [source, text],
            [config, fs.readFileSync(config, "utf8")],
          ].map(([file, value]) => [
            file,
            {
              readFile: {
                ok: true as const,
                hash: crypto.createHash("sha256").update(value!).digest("hex"),
              },
            },
          ]);
          fs.writeFileSync(output, text);
          return {
            status: 0,
            diagnostics: [],
            stdout: "",
            stderr: "",
            emittedSources: { [output]: [source] },
            compilerObservations: Object.fromEntries(observations),
          };
        },
      });
      assert.equal(captures, 0, "a replayable identity needs no snapshot");
      const bytes = fs.existsSync(output)
        ? fs.readFileSync(output, "utf8")
        : undefined;
      assert.deepEqual(
        result.emittedSources,
        bytes === undefined ? undefined : { [output]: [source] },
      );
      return [result.status, bytes, builds - before, reads, result.stderr];
    };

    assert.deepEqual(await request(), [0, original, 1, 2, ""]);
    assert.deepEqual(await request(), [0, original, 0, 0, ""]);
    fs.writeFileSync(unrelated, "editor: after\n");
    assert.deepEqual(await request(), [0, original, 0, 0, ""]);

    const before = fs.statSync(source, { bigint: true });
    writeSource(edited);
    const after = fs.statSync(source, { bigint: true });
    assert.deepEqual(
      [after.size, after.mtimeNs],
      [before.size, before.mtimeNs],
    );
    assert.deepEqual(await request(), [0, edited, 1, 1, ""]);
    assert.deepEqual(await request(), [0, edited, 0, 0, ""]);

    fs.unlinkSync(source);
    assert.deepEqual(await request(), [
      1,
      undefined,
      1,
      0,
      "selected main missing",
    ]);
    writeSource(edited);
    assert.deepEqual(await request(), [0, edited, 0, 1, ""]);
  } finally {
    fs.rmSync(root, { recursive: true });
  }
}

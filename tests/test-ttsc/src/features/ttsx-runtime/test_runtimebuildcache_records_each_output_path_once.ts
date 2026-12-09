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
 * Verifies that a stored runtime build names each output path once and is read
 * with one parse of its payload.
 *
 * The record repeated every output path in the compiler's emitted-file listing
 * beside the provenance that already names it, and wrapped its payload in a
 * JSON string, so a warm run parsed megabytes of text twice for a large
 * project.
 *
 * 1. Publish a build whose producer reports both the emitted-file listing and the
 *    provenance of one output.
 * 2. Read the stored document: a header line holding the format and the hash of
 *    the payload text that follows, and a payload that names the output once.
 * 3. Request the build again and observe it restored without building.
 * 4. Store the same payload in the earlier string-wrapped shape and observe the
 *    next request build again instead of reusing it.
 *
 * @evidence contracts/testing.md#behavioral-verification RuntimeBuildCache publishes and restores through its production document and input proof over native files; the test reads the document it wrote.
 * @evidence contracts/testing.md#independent-expectations The output path is authored by the test, its occurrences are counted in the raw document text, and Node SHA-256 over the text after the header line supplies the expected hash.
 * @evidence contracts/testing.md#distinguishing-cases A current document is reused, while the same payload in the string-wrapped shape is refused and rebuilt, so a reader that accepted either shape could not pass.
 * @evidence contracts/testing.md#execution-ownership The named test-ttsc unit runs the production cache with a provided producer and no compiler; every request owns a fresh output directory and content session, and finally removes the temporary root.
 */
export async function test_runtimebuildcache_records_each_output_path_once(): Promise<void> {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-build-record-")),
  );
  try {
    const source = path.join(root, "main.ts");
    const config = path.join(root, "tsconfig.json");
    const directory = path.join(root, "builds");
    const contentStore = path.join(root, "content");
    const text = "exports.value = 41;\n";
    fs.writeFileSync(config, '{"include":["main.ts"]}\n');
    fs.writeFileSync(source, text);

    let builds = 0;
    let sequence = 0;
    const request = async () => {
      const stats = [source, config].map((file) =>
        fs.statSync(file, { bigint: true }),
      );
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
      const result = RuntimeBuildCache.run({
        directory,
        emitDir,
        capture: () => undefined,
        identity: () => "selected-main",
        admit: () => true,
        replay: (recorded, excluded, first) => {
          const contents = RuntimeInputContents.open(
            config,
            store,
            RuntimeInputProof.textCodec,
          );
          try {
            return RuntimeInputProof.replay(
              recorded.compilerObservations!,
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
          fs.writeFileSync(output, text);
          return {
            status: 0,
            diagnostics: [],
            stdout: "",
            stderr: "",
            emittedFiles: [output],
            emittedSources: { [output]: [source] },
            compilerObservations: Object.fromEntries(
              [source, config].map((file) => [
                file,
                {
                  readFile: {
                    ok: true as const,
                    hash: crypto
                      .createHash("sha256")
                      .update(fs.readFileSync(file, "utf8"))
                      .digest("hex"),
                  },
                },
              ]),
            ),
          };
        },
      });
      assert.equal(result.status, 0, result.stderr);
      assert.deepEqual(result.emittedSources, { [output]: [source] });
      assert.equal(fs.readFileSync(output, "utf8"), text);
      return { built: builds - before, output };
    };
    const document = () => {
      const names = fs
        .readdirSync(directory)
        .filter((name) => /^[0-9a-f]{64}\.json$/.test(name));
      assert.equal(names.length, 1, JSON.stringify(names));
      return path.join(directory, names[0]!);
    };

    const first = await request();
    assert.equal(first.built, 1);
    const file = document();
    const stored = fs.readFileSync(file, "utf8");
    const headerEnd = stored.indexOf("\n");
    assert.notEqual(headerEnd, -1);
    const header = JSON.parse(stored.slice(0, headerEnd));
    const payload = stored.slice(headerEnd + 1);
    assert.deepEqual(header, {
      format: "ttsx-runtime-build-v3",
      hash: crypto.createHash("sha256").update(payload).digest("hex"),
    });
    const spelled = JSON.stringify(first.output).slice(1, -1);
    assert.equal(stored.split(spelled).length - 1, 1);
    assert.equal(JSON.parse(payload).result.emittedFiles, undefined);

    assert.equal((await request()).built, 0);

    fs.writeFileSync(
      file,
      JSON.stringify({ format: header.format, hash: header.hash, payload }),
    );
    assert.equal((await request()).built, 1);
    assert.equal((await request()).built, 0);
  } finally {
    fs.rmSync(root, { recursive: true });
  }
}

import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { PluginDescriptorEvaluationCache } from "../../../../../packages/ttsc/src/plugin/internal/load/PluginDescriptorEvaluationCache";
import { realpathHostInputPaths } from "../../../../../packages/ttsc/src/plugin/internal/load/realpathHostInputPaths";
import { readCapabilityResolution } from "../../../../../packages/ttsc/src/plugin/internal/readCapabilityResolution";
import { writeCapabilityResolution } from "../../../../../packages/ttsc/src/plugin/internal/writeCapabilityResolution";

interface Observation {
  complete: boolean;
  hashes: Record<string, string | null>;
  inputs: string[];
  realpaths: Record<string, string | null>;
}

interface Recorder {
  beginResolution(specifier: string, parent: string): unknown;
  endResolution(token: unknown, selected: string | undefined): void;
  finish(): Observation;
  recordFile(file: string): void;
}

const RECORDER_PATH = fileURLToPath(
  new URL(
    "../../../../../packages/ttsc/driver/resolutioninputs/recorder.cjs",
    import.meta.url,
  ),
);
const { createResolutionInputRecorder } = createRequire(import.meta.url)(
  RECORDER_PATH,
) as {
  createResolutionInputRecorder(options: { extensions: string[] }): Recorder;
};

/**
 * Verifies a selected file cannot borrow a missing-candidate cache proof.
 *
 * A custom resolver can select a path outside the enumerated candidates and
 * return that path without loading it. An absent selected file is still an
 * input, but a null hash and physical path cannot prove that selection.
 *
 * 1. Settle path and file-URL selections outside candidate enumeration while their
 *    files are absent or removed.
 * 2. Compare a present selected file, a failed lookup and a non-file URL.
 * 3. Assert only the absent selected files lose reusable proof in both caches.
 * 4. On POSIX, check FIFO candidates and physical proofs for byte paths that
 *    cannot be represented as UTF-8.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises the production recorder's begin/end/finish seam with a custom resolver's possible selected values, then passes its exact observations to the real descriptor and capability cache writers/readers: vanished selections never replay while stable selections do.
 * @evidence contracts/testing.md#independent-expectations Literal selected paths outside the ordinary package candidates and native file existence define the oracle; SHA-256 over authored bytes and native realpath define the healthy proof independently of the recorder.
 * @evidence contracts/testing.md#distinguishing-cases Covers absent and vanished selections, a present file, a failed lookup, a builtin URL, POSIX FIFO candidates, and Linux same-content raw symlink targets whose decoded spellings collide. The descriptor cache accepts the unchanged raw target and rejects a retarget.
 * @evidence contracts/testing.md#execution-ownership This discoverable unit calls the shared recorder over one owned temporary tree. The POSIX case uses bounded direct mkfifo and Node children. It installs no global resolver hook and starts no compiler; finally removes its tree.
 */
export function test_resolution_input_recorder_requires_positive_selected_file_proof(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsc-selected-proof-")),
  );
  const parent = path.join(root, "entry.cjs");
  fs.writeFileSync(parent, "// importer\n");
  fs.writeFileSync(path.join(root, "package.json"), "{}");
  const recorder = (): Recorder =>
    createResolutionInputRecorder({ extensions: [".cjs", ".js"] });
  const refused = (result: Observation, selected: string): void => {
    assert.equal(result.complete, true);
    assert.ok(result.inputs.includes(selected), selected);
    assert.equal(Object.hasOwn(result.hashes, selected), false, selected);
    assert.equal(Object.hasOwn(result.realpaths, selected), false, selected);
  };
  try {
    const absent = path.join(root, "external", "virtual.cjs");
    const missingPath = recorder();
    missingPath.endResolution(
      missingPath.beginResolution("./virtual", parent),
      absent,
    );
    const vanished = missingPath.finish();
    refused(vanished, absent);
    fs.mkdirSync(path.dirname(absent));
    fs.writeFileSync(absent, "module.exports=1;\n");
    refused(missingPath.finish(), absent);

    const removed = path.join(root, "external", "removed.cjs");
    fs.writeFileSync(removed, "module.exports=2;\n");
    const removedFile = recorder();
    const removedToken = removedFile.beginResolution("./removed", parent);
    fs.rmSync(removed);
    removedFile.endResolution(removedToken, pathToFileURL(removed).href);
    refused(removedFile.finish(), removed);

    const present = path.join(root, "external", "present.cjs");
    const contents = "module.exports=3;\n";
    fs.writeFileSync(present, contents);
    const presentFile = recorder();
    presentFile.endResolution(
      presentFile.beginResolution("./present", parent),
      present,
    );
    const proven = presentFile.finish();
    assert.equal(proven.complete, true);
    assert.equal(
      proven.hashes[present],
      crypto.createHash("sha256").update(contents).digest("hex"),
    );
    assert.equal(proven.realpaths[present], fs.realpathSync.native(present));

    const descriptorEntry = path.join(root, "descriptor.json");
    const descriptorEvaluation = (observed: Observation) => ({
      descriptor: { hostInputHashes: {} },
      hostInputHashes: observed.hashes,
      hostInputRealpaths: observed.realpaths,
      inputs: observed.inputs,
      observationsComplete: observed.complete,
    });
    PluginDescriptorEvaluationCache.write(
      descriptorEntry,
      descriptorEvaluation(vanished),
    );
    assert.equal(PluginDescriptorEvaluationCache.read(descriptorEntry), null);
    PluginDescriptorEvaluationCache.write(
      descriptorEntry,
      descriptorEvaluation(proven),
    );
    assert.deepEqual(
      PluginDescriptorEvaluationCache.read(descriptorEntry),
      descriptorEvaluation(proven),
    );

    const capabilityKey = {
      cwd: root,
      env: { TTSC_CACHE_DIR: path.join(root, "capability-cache") },
      tsconfig: "tsconfig.json",
      version: "selected-proof-fixture",
    };
    const capabilityAnswer = (observed: Observation) => ({
      hostInputHashes: observed.hashes,
      hostInputRealpaths: observed.realpaths,
      hostInputs: observed.inputs,
      manifest: "[]",
      pluginSources: {},
      plugins: [],
      projectContext: null,
    });
    assert.equal(
      writeCapabilityResolution(capabilityKey, capabilityAnswer(vanished)),
      null,
    );
    assert.equal(readCapabilityResolution(capabilityKey), null);
    assert.notEqual(
      writeCapabilityResolution(capabilityKey, capabilityAnswer(proven)),
      null,
    );
    assert.notEqual(readCapabilityResolution(capabilityKey), null);

    const failed = recorder();
    failed.endResolution(failed.beginResolution("missing", parent), undefined);
    const missingCandidate = path.join(
      root,
      "node_modules",
      "missing",
      "package.json",
    );
    const failedResult = failed.finish();
    assert.ok(failedResult.inputs.includes(missingCandidate));
    assert.equal(failedResult.hashes[missingCandidate], null);
    assert.equal(failedResult.realpaths[missingCandidate], null);

    const builtin = recorder();
    builtin.endResolution(
      builtin.beginResolution("node:fs", parent),
      "node:fs",
    );
    assert.equal(
      builtin.finish().inputs.includes(path.resolve("node:fs")),
      false,
    );

    if (process.platform !== "win32") {
      const base = path.join(root, "fifo-candidate");
      const manifest = path.join(base, "package.json");
      const candidate = `${base}.js`;
      const selection = path.join(base, "index.cjs");
      fs.mkdirSync(base);
      fs.writeFileSync(selection, contents);
      const created = spawnSync("mkfifo", [manifest, candidate], {
        encoding: "utf8",
        timeout: 120_000,
      });
      assert.equal(created.error, undefined);
      assert.equal(created.status, 0, created.stderr);
      const observed = spawnSync(
        process.execPath,
        [
          "-e",
          `const [recorder, parent, selected] = process.argv.slice(1);
           const { createResolutionInputRecorder } = require(recorder);
           const inputs = createResolutionInputRecorder({ extensions: [".cjs", ".js"] });
           inputs.endResolution(inputs.beginResolution("./fifo-candidate", parent), selected);
           process.stdout.write(JSON.stringify(inputs.finish()));`,
          RECORDER_PATH,
          parent,
          selection,
        ],
        { encoding: "utf8", timeout: 120_000 },
      );
      assert.equal(observed.error, undefined);
      assert.equal(observed.status, 0, observed.stderr);
      const result = JSON.parse(observed.stdout) as Observation;
      assert.equal(result.complete, true);
      for (const fifo of [manifest, candidate]) {
        assert.ok(result.inputs.includes(fifo), fifo);
        assert.equal(result.hashes[fifo], null, fifo);
        assert.equal(result.realpaths[fifo], fs.realpathSync.native(fifo));
      }
      assert.equal(result.hashes[selection], proven.hashes[present]);
      assert.equal(
        result.realpaths[selection],
        fs.realpathSync.native(selection),
      );
    }

    if (process.platform === "linux") {
      const prefix = Buffer.from(root + path.sep);
      const first = Buffer.concat([prefix, Buffer.from([0xff])]);
      const second = Buffer.concat([prefix, Buffer.from([0xfe])]);
      const link = path.join(root, "byte-target.cjs");
      fs.writeFileSync(first, contents);
      try {
        fs.writeFileSync(second, contents);
        fs.symlinkSync(first, link);
        const originalSpelling = fs.realpathSync.native(link);
        const proof = recorder();
        proof.recordFile(link);
        const original = proof.finish();
        const witness = `/\0ttsc-raw/${first.toString("base64url")}`;
        assert.equal(original.realpaths[link], witness);
        assert.equal(realpathHostInputPaths([link])[link], witness);
        PluginDescriptorEvaluationCache.write(
          descriptorEntry,
          descriptorEvaluation(original),
        );
        assert.notEqual(
          PluginDescriptorEvaluationCache.read(descriptorEntry),
          null,
        );

        fs.unlinkSync(link);
        fs.symlinkSync(second, link);
        assert.equal(fs.realpathSync.native(link), originalSpelling);
        assert.equal(fs.readFileSync(link, "utf8"), contents);
        assert.equal(
          PluginDescriptorEvaluationCache.read(descriptorEntry),
          null,
        );
      } finally {
        fs.unlinkSync(first);
        if (fs.existsSync(second)) fs.unlinkSync(second);
      }
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

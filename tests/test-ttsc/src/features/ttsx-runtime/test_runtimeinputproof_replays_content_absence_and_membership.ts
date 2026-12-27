import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { RuntimeInputProof } from "../../../../../packages/ttsc/src/compiler/internal/build/RuntimeInputProof";
import type { TtscBuildResult } from "../../../../../packages/ttsc/src/structures/internal/TtscBuildResult";

/**
 * Verifies retained input predicates against actual portable filesystem
 * changes.
 *
 * 1. Admit a BOM-decoded source, raw host input and absent candidates.
 * 2. Contrast directory membership, content changes and missing proof.
 * 3. Refuse a changed, newly set or newly unset recorded environment read. Refuse
 *    producer-declared incompleteness and unsupported native codecs.
 * 4. Admit inputs given by hash and place alone, and what a caller has seen.
 *
 * @evidence contracts/testing.md#behavioral-verification Production admission reads real files and compares authored witnesses; equivalent compiler text with different BOM bytes stays valid until the independent raw host witness is supplied, while source changes, candidate creation and directory members invalidate reuse. A recorded environment read admits only the build environment that still has its value or absence.
 * @evidence contracts/testing.md#independent-expectations Standard SHA-256 of authored text and raw bytes supplies the two distinct witness codecs. Literal existence, sorted members and failure markers define expectations without calling a product hash helper. Environment expectations are the literal recorded values and authored environments.
 * @evidence contracts/testing.md#distinguishing-cases UTF-8/UTF-16 BOM equivalence contrasts raw-byte inequality; absent/present candidates, a missing host input below a regular file, empty/nonempty directories, complete/incomplete producers and supported/unknown codecs distinguish admission from fallback. Environment cases contrast an equal value with a changed value, a recorded absence that became set, a recorded value that became unset, and an unrelated variable that changed without being recorded.
 * @evidence contracts/testing.md#execution-ownership The unit runner discovers this named export and calls portable production predicate semantics; no native compiler, artifact build or installed consumer is involved.
 */
export function test_runtimeinputproof_replays_content_absence_and_membership(): void {
  const root = fs.realpathSync.native(
    fs.mkdtempSync(path.join(os.tmpdir(), "ttsx-input-proof-")),
  );
  const source = path.join(root, "source.ts");
  const candidate = path.join(root, "missing.ts");
  const blocked = path.join(source, "missing.ts");
  const directory = path.join(root, "members");
  const hash = (bytes: string | Buffer): string =>
    crypto.createHash("sha256").update(bytes).digest("hex");
  const text = "export const value = 7;\n";
  fs.mkdirSync(directory);
  fs.writeFileSync(
    source,
    Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]),
  );
  const result: TtscBuildResult = {
    status: 0,
    diagnostics: [],
    stdout: "",
    stderr: "",
    graph: {
      edges: {},
      globals: [],
      configs: [],
      useCaseSensitiveFileNames: true,
      inputObservations: {
        "source.ts": { readFile: { ok: true, hash: hash(text) } },
        "missing.ts": { fileExists: false, stat: "missing" },
        members: {
          directoryExists: true,
          accessibleEntries: { directories: [], files: [] },
        },
      },
    },
  };
  const sourceObservation = result.graph!.inputObservations!["source.ts"]!;
  let environment: NodeJS.ProcessEnv = {};
  const holds = (): boolean =>
    RuntimeInputProof.holds(result, root, path.join(root, "emit"), environment);
  try {
    assert.equal(holds(), true);
    const raw = fs.readFileSync(source);
    sourceObservation.nativePredicates = [
      {
        version: 1,
        kind: "file",
        digest: hash(raw),
        realpath: source,
        identityStable: true,
        scope: "cache",
      },
    ];
    assert.equal(holds(), true);
    fs.writeFileSync(source, Buffer.from(text));
    assert.equal(holds(), false);
    fs.writeFileSync(source, raw);
    delete sourceObservation.nativePredicates;
    fs.writeFileSync(
      source,
      Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(text, "utf16le")]),
    );
    assert.equal(holds(), true);
    assert.deepEqual(RuntimeInputProof.observeHostInput(blocked), [null, null]);
    // A link to nothing is an absent input, although the link is there.
    const dangling = path.join(root, "dangling");
    fs.symlinkSync(path.join(root, "gone"), dangling, "junction");
    assert.deepEqual(RuntimeInputProof.observeHostInput(dangling), [
      null,
      null,
    ]);
    result.hostInputs = [source, blocked];
    result.hostInputHashes = {
      [blocked]: null,
      [source]: hash(
        Buffer.concat([Buffer.from([0xef, 0xbb, 0xbf]), Buffer.from(text)]),
      ),
    };
    result.hostInputRealpaths = {
      [source]: fs.realpathSync.native(source),
      [blocked]: null,
    };
    assert.equal(holds(), false);
    result.hostInputHashes[source] = hash(fs.readFileSync(source));
    assert.equal(holds(), true);
    result.hostInputs.push(directory);
    result.hostInputHashes[directory] = hash("ttsc:host-input:directory\0");
    result.hostInputRealpaths[directory] = fs.realpathSync.native(directory);
    assert.equal(holds(), true);
    fs.rmdirSync(directory);
    fs.writeFileSync(directory, "replaced directory");
    assert.equal(holds(), false);
    fs.unlinkSync(directory);
    fs.mkdirSync(directory);
    assert.equal(holds(), true);
    fs.writeFileSync(candidate, "export {};\n");
    assert.equal(holds(), false);
    fs.unlinkSync(candidate);
    fs.writeFileSync(path.join(directory, "added.ts"), "export {};\n");
    assert.equal(holds(), false);
    fs.unlinkSync(path.join(directory, "added.ts"));
    assert.equal(holds(), true);
    result.environmentInputs = {
      TTSC_TEST_TRACKED_ENV_MODE: "test",
      TTSC_TEST_TRACKED_ENV_UNSET: null,
    };
    environment = {
      TTSC_TEST_TRACKED_ENV_MODE: "test",
      TTSC_TEST_UNRECORDED: "a",
    };
    let scans = 0;
    environment = new Proxy(environment, {
      ownKeys(target) {
        ++scans;
        return Reflect.ownKeys(target);
      },
    });
    assert.equal(holds(), true, "the recorded environment still holds");
    assert.ok(scans <= (process.platform === "win32" ? 1 : 0));
    environment = {
      TTSC_TEST_TRACKED_ENV_MODE: "test",
      TTSC_TEST_UNRECORDED: "b",
    };
    assert.equal(holds(), true, "an unrecorded variable is not an input");
    environment = { TTSC_TEST_TRACKED_ENV_MODE: "production" };
    assert.equal(holds(), false, "a changed value is a changed input");
    environment = {
      TTSC_TEST_TRACKED_ENV_MODE: "test",
      TTSC_TEST_TRACKED_ENV_UNSET: "",
    };
    assert.equal(holds(), false, "a recorded absence must stay absent");
    environment = {};
    assert.equal(holds(), false, "a recorded value must stay set");
    environment = { TTSC_TEST_TRACKED_ENV_MODE: "test" };
    assert.equal(holds(), true);
    result.observationsComplete = false;
    assert.equal(holds(), false);
    delete result.observationsComplete;
    delete result.hostInputRealpaths[source];
    assert.equal(holds(), false);
    result.hostInputRealpaths[source] = fs.realpathSync.native(source);
    result.graph!.inputProofFailures = { "source.ts": "content-changed" };
    assert.equal(holds(), false);
    delete result.graph!.inputProofFailures;
    sourceObservation.nativePredicates = [
      {
        version: 2,
        kind: "file",
        digest: hash(fs.readFileSync(source)),
        realpath: source,
        identityStable: true,
      } as never,
    ];
    assert.equal(holds(), false);

    // A producer that names no questions gives a hash and a place per input.
    fs.writeFileSync(source, text);
    const hashed: TtscBuildResult = {
      diagnostics: [],
      graph: {
        configs: [],
        edges: {},
        globals: [],
        inputHashes: { "missing.ts": null, "source.ts": hash(text) },
        inputRealpaths: { "missing.ts": null, "source.ts": source },
        useCaseSensitiveFileNames: true,
      },
      hostInputHashes: { [source]: "observed" },
      hostInputRealpaths: { [source]: source },
      hostInputs: [source],
      status: 0,
      stderr: "",
      stdout: "",
    };
    // What the caller has just seen of a host input is not read again.
    const proven = (compilerReplayed = false, seen = "observed"): boolean =>
      RuntimeInputProof.holds(
        hashed,
        root,
        path.join(root, "emit"),
        {},
        compilerReplayed,
        new Map([[source, [source, seen]]]),
      );
    assert.equal(proven(), true);
    assert.equal(proven(false, "moved"), false);
    fs.writeFileSync(candidate, text);
    assert.equal(proven(), false, "an absent input is there");
    assert.equal(proven(true), true, "the caller replays the compiler's own");
    fs.unlinkSync(candidate);
    fs.writeFileSync(source, "export const value = 8;\n");
    assert.equal(proven(), false, "an edited input");
    fs.writeFileSync(source, text);
    hashed.graph!.inputRealpaths!["source.ts"] = candidate;
    assert.equal(proven(), false, "an input that lay elsewhere");
    hashed.graph!.inputRealpaths!["source.ts"] = source;
    // A plugin's own questions are asked whoever replays the compiler's, but
    // never about what the build itself writes.
    for (const [name, expected] of [
      ["source.ts", false],
      ["emit/made.js", true],
    ] as const) {
      hashed.graph!.inputObservations = {
        [name]: {
          nativePredicates: [
            {
              digest: "another",
              identityStable: true,
              kind: "file",
              realpath: source,
              scope: "cache",
              version: 1,
            },
          ],
        },
      };
      assert.equal(proven(true), expected, name);
    }
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
}

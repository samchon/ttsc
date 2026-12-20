import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

import { wrapCacheStores } from "../../../../packages/metro/src/core/cacheStores";
import { buildTransformEvidence } from "../../../../packages/metro/src/core/transformEvidence";
import {
  type TtscWatchInput,
  captureWatchInputBaseline,
} from "../../../../packages/unplugin/src/api";

interface MemoryStore {
  name: string;
  get(key: Buffer): unknown | Promise<unknown>;
  set(key: Buffer, value: unknown): void | Promise<void>;
  clear(): void;
}

const ENV_NAME = "TTSC_METRO_STORE_EVIDENCE_TEST";

function createMemoryStore(): MemoryStore {
  const entries = new Map<string, string>();
  return {
    name: "memory",
    get(key) {
      const stored = entries.get(key.toString("hex"));
      return stored === undefined ? null : JSON.parse(stored);
    },
    set(key, value) {
      entries.set(key.toString("hex"), JSON.stringify(value));
    },
    clear() {
      entries.clear();
    },
  };
}

function observedInput(file: string): TtscWatchInput {
  const baseline = captureWatchInputBaseline(file, undefined, {});
  assert.ok(baseline, `unstable baseline for ${file}`);
  return {
    file,
    evidence: {
      identity: baseline.identity,
      missing: false,
      state: { codec: "host", hash: baseline.hostHash },
    },
  };
}

/**
 * Verifies wrapped cache stores admit only current, well-formed per-result
 * evidence and skip persisting volatile results.
 *
 * 1. Store a result with valid host and environment evidence; verify hits, content
 *    edits and restorations, environment edits and restorations, empty
 *    evidence, and clear forwarding.
 * 2. Validate predicate-candidate appearance, graph evidence and plugin-tree
 *    evidence against current disk facts.
 * 3. Store malformed or unsupported evidence directly through the raw store; every
 *    read returns a miss without throwing.
 * 4. Write a volatile result through the wrapper and verify the raw store holds
 *    nothing.
 * 5. Exercise array, factory, omitted-default and already-wrapped store shapes.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls production wrapCacheStores and buildTransformEvidence over real temporary files, verifying hits, misses after edits, hits after A-B-A restoration, candidate and tree invalidation, skipped volatile writes, clearing and all supported store shapes.
 * @evidence contracts/testing.md#independent-expectations Each expected hit or miss follows from literal authored file/environment changes and protocol shapes, never from recomputing keys or evidence values.
 * @evidence contracts/testing.md#distinguishing-cases Separates current evidence, changed file content, restored content, changed and restored environment, unset versus empty environment, empty-input evidence, missing-candidate appearance and removal, graph and plugin-tree changes, volatile results, missing evidence, malformed versions and shapes, unsupported codecs, relative paths and store configurations.
 * @evidence contracts/testing.md#execution-ownership One source unit owns its temporary root and in-memory stores in-process, restores its environment variable and removes the root in finally.
 */
export async function assertEvidenceCacheStoresFailClosed(): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-metro-store-evidence-"),
  );
  const previousEnv = process.env[ENV_NAME];
  try {
    const tracked = path.join(root, "tracked.txt");
    fs.writeFileSync(tracked, "one\n", "utf8");
    process.env[ENV_NAME] = "alpha";

    const raw = createMemoryStore();
    const wrapped = (wrapCacheStores([raw], root) as MemoryStore[])[0]!;
    assert.equal(wrapped.name, raw.name);
    const key = Buffer.from("valid-key");
    const valid = buildTransformEvidence(
      [observedInput(tracked)],
      { [ENV_NAME]: "alpha" },
      false,
    );
    await wrapped.set(key, {
      payload: 1,
      unstable_ttscMetroEvidence: valid,
    });
    assert.equal(((await wrapped.get(key)) as { payload: number }).payload, 1);

    fs.writeFileSync(tracked, "two\n", "utf8");
    assert.equal(await wrapped.get(key), null, "changed file content misses");
    fs.writeFileSync(tracked, "one\n", "utf8");
    assert.equal(
      ((await wrapped.get(key)) as { payload: number }).payload,
      1,
      "restoring the recorded content restores the hit",
    );

    process.env[ENV_NAME] = "beta";
    assert.equal(await wrapped.get(key), null, "changed environment misses");
    delete process.env[ENV_NAME];
    assert.equal(
      await wrapped.get(key),
      null,
      "an unset recorded environment differs from its previous value",
    );
    process.env[ENV_NAME] = "alpha";
    assert.equal(
      ((await wrapped.get(key)) as { payload: number }).payload,
      1,
      "restoring the environment restores the hit",
    );

    const emptyKey = Buffer.from("empty-key");
    const emptyEvidence = buildTransformEvidence(undefined, undefined, false);
    await wrapped.set(emptyKey, {
      payload: 2,
      unstable_ttscMetroEvidence: emptyEvidence,
    });
    assert.equal(
      ((await wrapped.get(emptyKey)) as { payload: number }).payload,
      2,
      "empty evidence preserves passthrough module results",
    );

    for (const [index, volatile] of [
      false,
      null,
      1,
      "true",
      {},
      [],
    ].entries()) {
      const markerKey = Buffer.from(`invalid-marker-${index}`);
      const entry = {
        unstable_ttscMetroEvidence: { ...emptyEvidence, volatile },
      };
      await wrapped.set(markerKey, entry);
      assert.equal(
        await raw.get(markerKey),
        null,
        "invalid volatility must not persist",
      );
      await raw.set(markerKey, entry);
      assert.equal(
        await wrapped.get(markerKey),
        null,
        "invalid volatility must miss",
      );
    }

    const candidate = path.join(root, "resolve-candidate");
    const candidateBaseline = captureWatchInputBaseline(
      candidate,
      undefined,
      {},
    );
    assert.ok(candidateBaseline);
    const candidateKey = Buffer.from("candidate-key");
    await wrapped.set(candidateKey, {
      payload: 8,
      unstable_ttscMetroEvidence: {
        version: 1,
        inputs: [
          {
            file: candidate,
            evidence: {
              identity: candidateBaseline.identity,
              missing: true,
              state: {
                codec: "predicates",
                observation: {
                  directoryExists: candidateBaseline.directoryExists,
                  fileExists: candidateBaseline.fileExists,
                  realpath: candidateBaseline.realpath,
                  stat: candidateBaseline.stat,
                },
              },
            },
          },
        ],
        environment: {},
      },
    });
    assert.equal(
      ((await wrapped.get(candidateKey)) as { payload: number }).payload,
      8,
      "a missing resolution candidate validates while still absent",
    );
    fs.writeFileSync(candidate, "now exists\n", "utf8");
    assert.equal(
      await wrapped.get(candidateKey),
      null,
      "a file appearing at a higher-priority resolution candidate misses",
    );
    fs.rmSync(candidate);
    assert.equal(
      ((await wrapped.get(candidateKey)) as { payload: number }).payload,
      8,
      "removing the appeared candidate restores the previous hit",
    );

    const graphKey = Buffer.from("graph-key");
    const graphBaseline = captureWatchInputBaseline(tracked, undefined, {});
    assert.ok(graphBaseline);
    const graphEvidence = {
      version: 1 as const,
      inputs: [
        {
          file: tracked,
          evidence: {
            identity: graphBaseline.identity,
            missing: false,
            state: {
              codec: "graph" as const,
              hash: graphBaseline.graphHash,
              realpath: graphBaseline.realpath.ok
                ? graphBaseline.realpath.path
                : null,
            },
          },
        },
      ],
      environment: {},
    };
    await wrapped.set(graphKey, {
      payload: 9,
      unstable_ttscMetroEvidence: graphEvidence,
    });
    assert.equal(
      ((await wrapped.get(graphKey)) as { payload: number }).payload,
      9,
      "graph evidence validates against current file facts",
    );
    fs.writeFileSync(tracked, "graph changed\n", "utf8");
    assert.equal(await wrapped.get(graphKey), null);
    fs.writeFileSync(tracked, "one\n", "utf8");

    const treeRoot = path.join(root, "plugin-tree");
    fs.mkdirSync(treeRoot);
    fs.writeFileSync(path.join(treeRoot, "main.go"), "package main\n", "utf8");
    const treeBaseline = captureWatchInputBaseline(treeRoot, undefined, {
      projectRoot: root,
      tree: true,
    });
    assert.ok(treeBaseline);
    assert.ok(typeof treeBaseline.tree === "string");
    const treeKey = Buffer.from("tree-key");
    await wrapped.set(treeKey, {
      payload: 10,
      unstable_ttscMetroEvidence: {
        version: 1,
        inputs: [
          {
            file: treeRoot,
            evidence: {
              identity: treeBaseline.identity,
              missing: false,
              state: { codec: "tree", digest: treeBaseline.tree },
            },
          },
        ],
        environment: {},
      },
    });
    assert.equal(
      ((await wrapped.get(treeKey)) as { payload: number }).payload,
      10,
      "plugin-tree evidence validates while sources match",
    );
    fs.writeFileSync(path.join(treeRoot, "main.go"), "package other\n", "utf8");
    assert.equal(
      await wrapped.get(treeKey),
      null,
      "editing a plugin source tree invalidates its evidence",
    );
    fs.writeFileSync(path.join(treeRoot, "main.go"), "package main\n", "utf8");

    const unsetKey = Buffer.from("unset-key");
    const unsetEvidence = buildTransformEvidence(
      [],
      { [ENV_NAME]: null },
      false,
    );
    const previousPresence = process.env[ENV_NAME];
    delete process.env[ENV_NAME];
    try {
      await wrapped.set(unsetKey, {
        payload: 3,
        unstable_ttscMetroEvidence: unsetEvidence,
      });
      assert.equal(
        ((await wrapped.get(unsetKey)) as { payload: number }).payload,
        3,
        "recorded absence matches an unset variable",
      );
      process.env[ENV_NAME] = "";
      assert.equal(
        await wrapped.get(unsetKey),
        null,
        "an empty value differs from a recorded absence",
      );
    } finally {
      if (previousPresence === undefined) delete process.env[ENV_NAME];
      else process.env[ENV_NAME] = previousPresence;
    }

    const volatileKey = Buffer.from("volatile-key");
    const volatileEvidence = buildTransformEvidence(
      [observedInput(tracked)],
      undefined,
      true,
    );
    await wrapped.set(volatileKey, {
      payload: 4,
      unstable_ttscMetroEvidence: volatileEvidence,
    });
    assert.equal(
      await raw.get(volatileKey),
      null,
      "volatile results are never written to the underlying store",
    );
    assert.equal(await wrapped.get(volatileKey), null);

    const rawKey = Buffer.from("raw-key");
    await raw.set(rawKey, { payload: 5 });
    assert.equal(
      await wrapped.get(rawKey),
      null,
      "results without evidence miss instead of throwing",
    );

    const malformed: unknown[] = [
      null,
      {},
      { version: 2, inputs: [], environment: {} },
      { version: 1, inputs: [] },
      { version: 1, inputs: [], environment: [] },
      { version: 1, inputs: "not-an-array", environment: {} },
      {
        version: 1,
        inputs: [
          {
            file: path.relative(root, tracked),
            evidence: valid.inputs[0]!.evidence,
          },
        ],
        environment: {},
      },
      { version: 1, inputs: [{ file: tracked }], environment: {} },
      {
        version: 1,
        inputs: [
          {
            file: tracked,
            evidence: {
              ...valid.inputs[0]!.evidence,
              state: {
                codec: "membership",
                digest: "x",
                directories: [],
                policy: {},
              },
            },
          },
        ],
        environment: {},
      },
      {
        version: 1,
        inputs: [
          {
            file: tracked,
            evidence: {
              ...valid.inputs[0]!.evidence,
              state: { codec: "unknown", hash: "x" },
            },
          },
        ],
        environment: {},
      },
      {
        version: 1,
        inputs: [
          {
            file: tracked,
            evidence: {
              ...valid.inputs[0]!.evidence,
              workspace: { entries: [] },
            },
          },
        ],
        environment: {},
      },
      { ...valid, volatile: true },
    ];
    for (const [index, evidence] of malformed.entries()) {
      const malformedKey = Buffer.from(`malformed-${index}`);
      await raw.set(malformedKey, {
        payload: 6,
        unstable_ttscMetroEvidence: evidence,
      });
      assert.equal(
        await wrapped.get(malformedKey),
        null,
        `malformed evidence ${index} returns a miss`,
      );
    }

    wrapped.clear?.();
    assert.equal(await wrapped.get(key), null, "clear forwards to the store");

    const functionRaw = createMemoryStore();
    const factory = wrapCacheStores(() => [functionRaw], root) as (
      metroCache: unknown,
    ) => MemoryStore[];
    const functionStores = factory({});
    assert.equal(functionStores.length, 1);
    assert.notEqual(functionStores[0], functionRaw);
    await functionStores[0]!.set(key, {
      payload: 7,
      unstable_ttscMetroEvidence: valid,
    });
    assert.equal(
      ((await functionStores[0]!.get(key)) as { payload: number }).payload,
      7,
      "factory cache stores are wrapped",
    );

    let fileStoreRoot: string | undefined;
    class FakeFileStore {
      readonly name = "file";
      constructor(options: { root: string }) {
        fileStoreRoot = options.root;
      }
      get() {
        return null;
      }
      set() {}
      clear() {}
    }
    const defaultFactory = wrapCacheStores(undefined, root) as (metro: {
      FileStore: typeof FakeFileStore;
    }) => MemoryStore[];
    const defaultStores = defaultFactory({ FileStore: FakeFileStore });
    assert.equal(defaultStores.length, 1);
    assert.equal(fileStoreRoot, path.join(os.tmpdir(), "metro-cache"));
    assert.notEqual(defaultStores[0], undefined);

    const wrappedAgain = wrapCacheStores([wrapped], root) as MemoryStore[];
    assert.equal(
      wrappedAgain[0],
      wrapped,
      "wrapping an already wrapped store preserves the wrapper",
    );
  } finally {
    if (previousEnv === undefined) delete process.env[ENV_NAME];
    else process.env[ENV_NAME] = previousEnv;
    fs.rmSync(root, { force: true, recursive: true, maxRetries: 10 });
  }
}

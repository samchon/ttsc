import { TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import {
  buildTransformEvidence,
  recordTransformEvidence,
} from "../../../../packages/metro/src/core/transformEvidence";
import {
  type TtscWatchInput,
  captureWatchInputBaseline,
} from "../../../../packages/unplugin/src/api";
import { TestMetroRuntime } from "./metro-runtime";

const ENV_NAME = "TTSC_METRO_WORKER_EVIDENCE_TEST";

/** The protocol value of a result for which nothing was recorded. */
const EMPTY_EVIDENCE = { environment: {}, inputs: [], version: 1 };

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
 * Verifies the Metro worker transformer wrapper delegates inside a per-call
 * evidence context, attaches the recorded evidence and preserves original
 * response fields.
 *
 * 1. Call the wrapper concurrently for modules recording clean, volatile and
 *    absent evidence through the production async evidence context.
 * 2. Assert each response keeps the original worker's fields and carries its own
 *    evidence without cross-call leakage.
 * 3. Assert the original worker receives every transform argument unchanged.
 * 4. Assert cache-key delegation forwards the config and options, returns an empty
 *    contribution when the original module lacks the callback, and resolves the
 *    original worker from the project root, then from the adapter.
 *
 * @evidence contracts/testing.md#behavioral-verification Calls production packages/metro/src/worker transform and getCacheKey with temporary CommonJS original worker modules and the production evidence context, asserting response fields, per-call evidence and delegated key results.
 * @evidence contracts/testing.md#independent-expectations Literal fixture file paths, response markers, forwarded argument references and delegated key strings are authored. The empty evidence is the literal protocol value, and node:crypto digests the JSON text of the environment value.
 * @evidence contracts/testing.md#distinguishing-cases Separates clean host evidence, volatile evidence, absent evidence fallback, concurrent calls, preserved original fields, full argument forwarding, delegated key, absent original getCacheKey and project-relative original path resolution. An absent, empty or non-string recorded worker means the project's own one, whose primitive result still carries evidence. A name the project lacks is answered by the adapter's packages, and one nobody has fails by its name.
 * @evidence contracts/testing.md#execution-ownership One source unit owns temporary project and worker fixtures in-process, and removes its roots in finally.
 */
export async function assertWorkerTransformerAttachesEvidence(): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-metro-worker-root-"),
  );
  const fixtureRoot = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-metro-worker-fixture-"),
  );
  try {
    const fileA = path.join(root, "src/a.ts");
    const fileB = path.join(root, "src/b.ts");
    TestProject.writeFiles(root, {
      "src/a.ts": "export const a = 1;\n",
      "src/b.ts": "export const b = 2;\n",
    });
    const transformCalls: Array<{
      config: unknown;
      projectRoot: string;
      projectRelativePath: string;
      data: Buffer;
      options: unknown;
      assetUrlPath: unknown;
    }> = [];
    const cacheKeyCalls: unknown[][] = [];
    let overtake!: () => void;
    const overtaken = new Promise<void>((resolve) => (overtake = resolve));
    const bridge = {
      transform: async (
        config: unknown,
        projectRoot: string,
        projectRelativePath: string,
        data: Buffer,
        options: unknown,
        assetUrlPath: unknown,
      ) => {
        transformCalls.push({
          config,
          projectRoot,
          projectRelativePath,
          data,
          options,
          assetUrlPath,
        });
        if (projectRelativePath === "src/a.ts") {
          recordTransformEvidence(
            buildTransformEvidence(
              [observedInput(fileA)],
              { [ENV_NAME]: "alpha" },
              false,
            ),
          );
          // The other calls record and answer before this one goes on.
          await overtaken;
        } else if (projectRelativePath === "src/b.ts") {
          recordTransformEvidence(
            buildTransformEvidence([observedInput(fileB)], undefined, true),
          );
          await new Promise((resolve) => setImmediate(resolve));
          setImmediate(overtake);
        }
        return {
          dependencies: [{ name: projectRelativePath, data: {} }],
          marker: `original:${projectRelativePath}`,
          output: [
            {
              data: { code: `original:${projectRelativePath}` },
              type: "js/module",
            },
          ],
        };
      },
      getCacheKey: (...args: unknown[]) => {
        cacheKeyCalls.push(args);
        return "delegated-key";
      },
    };

    const worker = await TestMetroRuntime.loadWorker();
    const config = {
      __ttscMetroOriginalTransformerPath: TestMetroRuntime.writeWorker(
        path.join(fixtureRoot, "worker-original.cjs"),
        bridge,
      ),
      transformer: {},
    };
    TestMetroRuntime.writeWorker(path.join(fixtureRoot, "worker-no-key.cjs"), {
      transform: bridge.transform,
    });
    const contentA = Buffer.from("export const a = 1;\n");
    const contentB = Buffer.from("export const b = 2;\n");
    const contentC = Buffer.from("export type C = 1;\n");
    const optionsA = { platform: "ios" };
    const optionsB = { platform: "android" };
    const optionsC = { platform: "web" };
    const [resultA, resultB, resultC] = await Promise.all([
      worker.transform(config, root, "src/a.ts", contentA, optionsA),
      worker.transform(config, root, "src/b.ts", contentB, optionsB),
      worker.transform(
        config,
        root,
        "src/c.ts",
        contentC,
        optionsC,
        "assets/c",
      ),
    ]);

    assert.equal(resultA.marker, "original:src/a.ts");
    assert.deepEqual(resultA.dependencies, [{ name: "src/a.ts", data: {} }]);
    assert.deepEqual(resultA.output, [
      {
        data: { code: "original:src/a.ts" },
        type: "js/module",
      },
    ]);
    assert.equal(resultA.unstable_ttscMetroEvidence.version, 1);
    assert.equal(resultA.unstable_ttscMetroEvidence.volatile, undefined);
    assert.equal(resultA.unstable_ttscMetroEvidence.inputs.length, 1);
    assert.equal(resultA.unstable_ttscMetroEvidence.inputs[0].file, fileA);
    assert.deepEqual(resultA.unstable_ttscMetroEvidence.environment, {
      [ENV_NAME]: createHash("sha256").update('"alpha"').digest("hex"),
    });

    assert.equal(resultB.marker, "original:src/b.ts");
    assert.equal(resultB.unstable_ttscMetroEvidence.volatile, true);
    assert.equal(resultB.unstable_ttscMetroEvidence.inputs.length, 1);
    assert.equal(resultB.unstable_ttscMetroEvidence.inputs[0].file, fileB);

    assert.equal(resultC.marker, "original:src/c.ts");
    assert.deepEqual(
      resultC.unstable_ttscMetroEvidence,
      EMPTY_EVIDENCE,
      "an unrecorded call receives honest empty evidence",
    );

    const callA = transformCalls.find(
      (call) => call.projectRelativePath === "src/a.ts",
    )!;
    const callB = transformCalls.find(
      (call) => call.projectRelativePath === "src/b.ts",
    )!;
    const callC = transformCalls.find(
      (call) => call.projectRelativePath === "src/c.ts",
    )!;
    assert.equal(transformCalls.length, 3);
    assert.equal(callA.config, config);
    assert.equal(callA.projectRoot, root);
    assert.equal(callA.data, contentA);
    assert.equal(callA.options, optionsA);
    assert.equal(callA.assetUrlPath, undefined);
    assert.equal(callB.data, contentB);
    assert.equal(callB.options, optionsB);
    assert.equal(callC.data, contentC);
    assert.equal(callC.options, optionsC);
    assert.equal(callC.assetUrlPath, "assets/c");

    const cacheOptions = { projectRoot: root };
    assert.equal(
      worker.getCacheKey(config, cacheOptions),
      "delegated-key",
      "the original worker cache key is returned unchanged",
    );
    assert.equal(cacheKeyCalls.length, 1);
    assert.equal(cacheKeyCalls[0]![0], config);
    assert.equal(cacheKeyCalls[0]![1], cacheOptions);

    const noKeyConfig = {
      __ttscMetroOriginalTransformerPath: "./worker-no-key.cjs",
    };
    assert.equal(
      worker.getCacheKey(noKeyConfig, { projectRoot: fixtureRoot }),
      "",
      "an original worker without getCacheKey contributes no extra key",
    );

    // Without a recorded worker the project's own Metro worker is meant. A
    // result that is no object still carries evidence, and a key that is no
    // string contributes nothing.
    TestProject.writeFiles(root, {
      "node_modules/metro-transform-worker/index.js": [
        "exports.transform = async () => 'primitive';",
        "exports.getCacheKey = () => undefined;",
        "",
      ].join("\n"),
    });
    for (const unrecorded of [
      {},
      { __ttscMetroOriginalTransformerPath: "" },
      { __ttscMetroOriginalTransformerPath: 1 },
    ]) {
      assert.deepEqual(
        await worker.transform(unrecorded, root, "src/a.ts", contentA, {}),
        { unstable_ttscMetroEvidence: EMPTY_EVIDENCE },
      );
      assert.equal(worker.getCacheKey(unrecorded, { projectRoot: root }), "");
    }

    // A name the project lacks is looked up from the adapter, whose failure
    // names it.
    const absent = "@@ttsc-metro-absent-worker@@";
    for (const options of [
      { projectRoot: root },
      { projectRoot: "" },
      undefined,
    ])
      assert.throws(
        () =>
          worker.getCacheKey(
            { __ttscMetroOriginalTransformerPath: absent },
            options,
          ),
        (error: NodeJS.ErrnoException) =>
          error.code === "MODULE_NOT_FOUND" && error.message.includes(absent),
      );
    assert.equal(
      worker.getCacheKey(
        { __ttscMetroOriginalTransformerPath: "ttsc/package.json" },
        { projectRoot: root },
      ),
      "",
      "the adapter's own packages answer a name the project lacks",
    );
  } finally {
    fs.rmSync(root, { force: true, recursive: true, maxRetries: 10 });
    fs.rmSync(fixtureRoot, { force: true, recursive: true, maxRetries: 10 });
  }
}

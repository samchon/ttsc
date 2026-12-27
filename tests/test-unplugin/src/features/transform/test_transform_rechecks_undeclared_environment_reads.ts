import assert from "node:assert/strict";
import path from "node:path";

import { resolveOptions } from "../../../../../packages/unplugin/src/core/options/resolveOptions";
import { TERMINAL_TRANSFORM_GENERATIONS } from "../../../../../packages/unplugin/src/core/transform/cache/TERMINAL_TRANSFORM_GENERATIONS";
import { createTransformCacheKey } from "../../../../../packages/unplugin/src/core/transform/cache/createTransformCacheKey";
import { disposeCachedTransform } from "../../../../../packages/unplugin/src/core/transform/cache/disposeCachedTransform";
import { replaysTerminalGeneration } from "../../../../../packages/unplugin/src/core/transform/cache/replaysTerminalGeneration";
import { selectCachedGenerationAction } from "../../../../../packages/unplugin/src/core/transform/cache/selectCachedGenerationAction";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { deliverCachedTransform } from "../../../../../packages/unplugin/src/core/transform/deliverCachedTransform";
import { envelopeDerivation } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeDerivation";
import { TtscPassVerdictError } from "../../../../../packages/unplugin/src/core/transform/errors/TtscPassVerdictError";
import { TtscUnstableGenerationError } from "../../../../../packages/unplugin/src/core/transform/errors/TtscUnstableGenerationError";
import { captureTransformGeneration } from "../../../../../packages/unplugin/src/core/transform/generation/captureTransformGeneration";
import { projectWalkFailureFingerprint } from "../../../../../packages/unplugin/src/core/transform/generation/projectWalkFailureFingerprint";
import { collectProjectInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/project/collectProjectInputSnapshot";
import { resolveCompilerEnvironment } from "../../../../../packages/unplugin/src/core/transform/tsconfig/resolveCompilerEnvironment";
import { createSuppliedCompilerProject } from "../../internal/transform-project-cache/createSuppliedCompilerProject";

/**
 * Verifies that plugin environment reads govern every in-memory replay.
 *
 * The project can stay unchanged while a plugin would give a different answer.
 *
 * 1. Capture generations with and without undeclared reads.
 * 2. Restore a changed private value, then vary the worker and declared input.
 * 3. Compare successful delivery, pass failure and unstable verdicts in one turn.
 * 4. Join a rejection produced under different plugin inputs.
 *
 * @evidence contracts/testing.md#behavioral-verification Actual capture, admission, error delivery and terminal replay use a supplied project compiler. A cache join exercises the coordinator's rejection path.
 * @evidence contracts/testing.md#independent-expectations Only undeclared reads can depend on the private value. A proxy counts actual accesses to that value when only declared reads matter.
 * @evidence contracts/testing.md#distinguishing-cases Changed and restored values share the same disk state. A worker change alone preserves both generations and a declared change rejects both.
 * @evidence contracts/testing.md#execution-ownership One in-process unit owns the project and its cache. All environment changes use detached snapshots.
 */
export async function test_transform_rechecks_undeclared_environment_reads(): Promise<void> {
  const project = createSuppliedCompilerProject();
  const { cache, root } = project;
  const filesystem = transformFilesystem(cache);
  const file = project.file("a.ts");
  const source = project.read("a.ts");
  const tsconfig = path.join(root, "tsconfig.json");
  const inherited = resolveCompilerEnvironment();
  const initial = {
    PLUGIN_MODE: inherited.PLUGIN_MODE,
    PLUGIN_PRIVATE: "A",
    JEST_WORKER_ID: "1",
  };
  try {
    for (const undeclared of [true, false]) {
      const reads = {
        environmentInputs: { PLUGIN_MODE: initial.PLUGIN_MODE ?? null },
        ...(undeclared ? { environmentReadsUndeclared: true as const } : {}),
      };
      project.answer = async () => ({ ...project.compiled(), ...reads });
      const cached = await captureTransformGeneration({
        aliasPaths: {},
        compilerEnvironment: initial,
        compilerOptions: {},
        currentFile: file,
        currentSource: source,
        deliveryEpoch: 1,
        filesystem,
        projectRoot: root,
        retainNotifications: false,
        retainProjectMembership: false,
        trackProjectMembership: false,
        tsconfig,
      });
      try {
        const identities = envelopeDerivation(cached).identityContext;
        const snapshot = collectProjectInputSnapshot(
          root,
          identities,
          filesystem,
          undefined,
          { policy: cached.membershipPolicy },
        );
        assert.ok(snapshot.complete);
        const unstable = new TtscUnstableGenerationError("unstable", {
          cached,
          declaredInputs: undefined,
          inputStates: new Map(),
          projectInputHashes: snapshot.hashes,
          projectWalkComplete: true,
          projectWalkFailures: projectWalkFailureFingerprint(
            snapshot,
            undefined,
            root,
            identities,
          ),
        });
        const failed = {
          ...cached,
          result: {
            type: "failure" as const,
            diagnostics: [],
            typescript: {},
            ...reads,
          },
        };
        const generation = Promise.resolve(failed);
        cache.set("failure", generation);
        assert.throws(
          () =>
            deliverCachedTransform({
              cache,
              cached: failed,
              epoch: 1,
              file,
              generation,
              hooks: undefined,
              key: "failure",
              selection: { consulted: [tsconfig], filesystem, tsconfig },
              source,
            }),
          TtscPassVerdictError,
        );
        const verdict = TERMINAL_TRANSFORM_GENERATIONS.get(generation);
        assert.ok(verdict);
        for (const [changes, matches] of [
          [{}, true],
          [{ PLUGIN_PRIVATE: "B" }, !undeclared],
          [{ PLUGIN_PRIVATE: undefined }, !undeclared],
          [{ PLUGIN_PRIVATE: "A" }, true],
          [{ JEST_WORKER_ID: "2" }, true],
          [{ PLUGIN_MODE: `${initial.PLUGIN_MODE ?? ""}changed` }, false],
        ] as const) {
          let privateReads = 0;
          const environment = new Proxy(
            { ...initial, ...changes },
            {
              get(target, key) {
                if (key === "PLUGIN_PRIVATE") ++privateReads;
                return Reflect.get(target, key);
              },
            },
          );
          const props = {
            compilerEnvironment: environment,
            currentFile: file,
            currentSource: source,
            filesystem,
          };
          const action = selectCachedGenerationAction({
            cache: undefined,
            cached,
            environment,
            epoch: 1,
            file,
            generation: Promise.resolve(cached),
            key: "success",
            source,
          });
          assert.deepEqual(
            [
              action,
              replaysTerminalGeneration(verdict, 1, props),
              replaysTerminalGeneration(unstable, 1, props),
            ],
            [matches ? "serve" : "capture", matches, matches],
            "in-memory replay ignored the captured plugin environment",
          );
          if (!undeclared) assert.equal(privateReads, 0);
        }
        if (undeclared) {
          const options = resolveOptions({ project: tsconfig });
          const key = createTransformCacheKey({
            aliasPaths: {},
            compilerEnvironment: inherited,
            compilerOptions: options.compilerOptions,
            plugins: options.plugins,
            tsconfig,
          });
          project.answer = async () => project.compiled();
          const pending = Promise.resolve().then(() => {
            throw unstable;
          });
          cache.set(key, pending);
          assert.equal(
            await project.request("a.ts"),
            `/* compiled */ ${source}`,
          );
          assert.notEqual(cache.get(key), pending);
        }
      } finally {
        disposeCachedTransform(cached);
      }
    }
  } finally {
    project.release();
  }
}

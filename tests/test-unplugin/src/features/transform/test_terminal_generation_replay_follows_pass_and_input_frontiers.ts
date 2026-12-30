import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";
import { PluginBuildEnvironmentWitness } from "ttsc/plugin-source";

import { createInputObserver } from "../../../../../packages/unplugin/src/core/observer/createInputObserver";
import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { replaysTerminalGeneration } from "../../../../../packages/unplugin/src/core/transform/cache/replaysTerminalGeneration";
import { resetTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/resetTtscTransformCache";
import { retainPassVerdict } from "../../../../../packages/unplugin/src/core/transform/cache/retainPassVerdict";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { envelopeDerivation } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeDerivation";
import { TtscUnstableGenerationError } from "../../../../../packages/unplugin/src/core/transform/errors/TtscUnstableGenerationError";
import { createGenerationProofFailures } from "../../../../../packages/unplugin/src/core/transform/generation/createGenerationProofFailures";
import { createUnstableGenerationError } from "../../../../../packages/unplugin/src/core/transform/generation/createUnstableGenerationError";
import { projectWalkFailureFingerprint } from "../../../../../packages/unplugin/src/core/transform/generation/projectWalkFailureFingerprint";
import { collectProjectInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/project/collectProjectInputSnapshot";
import { walkSnapshotComplete } from "../../../../../packages/unplugin/src/core/transform/validation/walkSnapshotComplete";
import type { TtscWatchInput } from "../../../../../packages/unplugin/src/core/transform/watch/TtscWatchInput";
import { notifyRejectedGenerationInputs } from "../../../../../packages/unplugin/src/core/transform/watch/notifyRejectedGenerationInputs";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { observerWaves } from "../../internal/observerWaves";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";
import { observeValidationUnitGeneration } from "../../internal/transform-project-cache/observeValidationUnitGeneration";

/**
 * Verifies retained pass verdicts and unstable generations respect their pass,
 * environment reads, turn sharing, and plugin workspace recovery.
 *
 * 1. Retain a failure verdict and verify epoch scoping, idempotency, and rejection
 *    of non-failed or replaced owners.
 * 2. Verify recorded environment reads refute same-turn replay on change, while
 *    sharing one stable disk confirmation across 40 deliveries in a turn.
 * 3. Refute replay of a plugin workspace when its tool changes, and require its
 *    observer recovery to stay quiet initially and reload on source edits.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises `retainPassVerdict`, `replaysTerminalGeneration`, `notifyRejectedGenerationInputs`, and `createInputObserver` in process with counted file reads.
 * @evidence contracts/testing.md#independent-expectations Literal pass/fail replay verdicts, exact read-count invariance across 40 same-turn deliveries, and observer reload lists specify expectations independently.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts matching vs changed pass, unchanged vs changed/unset environment variables, same-turn vs next-turn edits, and quiet initial recovery vs edited plugin workspace source/tool.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit over temporary directories owned by the fixture; resets caches and disposes observers in finally.
 */
export async function test_terminal_generation_replay_follows_pass_and_input_frontiers(): Promise<void> {
  const fixture = createCachedDeliveryUnitFixture();
  let reads = 0;
  const cache = createTtscTransformCache({
    readFile: (file) => {
      reads += 1;
      return fs.readFileSync(file);
    },
  });
  const filesystem = transformFilesystem(cache);
  const root = path.dirname(path.dirname(fixture.file));
  const props = {
    compilerEnvironment: {},
    currentFile: fixture.file,
    currentSource: fixture.source,
    filesystem,
  };
  const observe = (
    result = fixture.good.result,
    compilerEnvironment?: NodeJS.ProcessEnv,
  ) => {
    TRANSFORM_RESULT_FILESYSTEM.set(result, filesystem);
    const cached = observeValidationUnitGeneration(
      root,
      result,
      compilerEnvironment,
    );
    cached.deliveryEpoch = 1;
    const identities = envelopeDerivation(cached).identityContext;
    const snapshot = collectProjectInputSnapshot(
      root,
      identities,
      filesystem,
      undefined,
      { policy: cached.membershipPolicy },
    );
    cached.projectDirectories = snapshot.projectDirectories;
    return new TtscUnstableGenerationError("literal unstable observation", {
      cached,
      declaredInputs: undefined,
      inputStates: new Map(),
      projectInputHashes: snapshot.hashes,
      projectWalkComplete: walkSnapshotComplete(snapshot, undefined),
      projectWalkFailures: projectWalkFailureFingerprint(
        snapshot,
        undefined,
        root,
        identities,
      ),
    });
  };
  const ledger = new TestFailureLedger();
  try {
    ledger.row(
      "retainPassVerdict enforces failure, epoch, and owner identity",
      () => {
        const promise = Promise.resolve(fixture.good);
        cache.set("failure", promise);
        const failed = {
          type: "failure" as const,
          typescript: {},
          diagnostics: [],
        };
        const original = new Error("literal compiler failure");
        const verdict = retainPassVerdict(
          cache,
          "failure",
          promise,
          1,
          failed,
          original,
        );
        assert.ok(verdict);
        assert.equal(verdict.message, "literal compiler failure");
        assert.equal(
          retainPassVerdict(
            cache,
            "failure",
            promise,
            1,
            failed,
            new Error("later"),
          ),
          verdict,
        );
        assert.equal(
          retainPassVerdict(
            cache,
            "failure",
            promise,
            undefined,
            failed,
            original,
          ),
          undefined,
        );
        assert.equal(
          retainPassVerdict(
            cache,
            "failure",
            promise,
            1,
            fixture.good.result,
            original,
          ),
          undefined,
        );
        cache.set("failure", Promise.resolve({ ...fixture.good }));
        assert.equal(
          retainPassVerdict(cache, "failure", promise, 1, failed, original),
          undefined,
        );
        assert.equal(replaysTerminalGeneration(verdict, 1, props), true);
        assert.equal(replaysTerminalGeneration(verdict, 2, props), false);
        assert.equal(
          replaysTerminalGeneration(verdict, undefined, props),
          false,
        );
      },
    );

    ledger.row(
      "recorded environment reads govern same-turn replay without extra disk reads",
      () => {
        const recorded = observe(
          {
            ...fixture.good.result,
            environmentInputs: { MODE: "development", UNSET: null },
          },
          { MODE: "development" },
        );
        const replay = (compilerEnvironment: NodeJS.ProcessEnv) =>
          replaysTerminalGeneration(recorded, 1, {
            ...props,
            compilerEnvironment,
          });
        assert.equal(replay({ MODE: "development" }), true);
        const confirmedReads = reads;
        assert.equal(
          replay({ MODE: "production" }),
          false,
          "a changed environment refutes the same-turn verdict",
        );
        assert.equal(replay({}), false);
        assert.equal(replay({ MODE: "development", UNSET: "" }), false);
        assert.equal(replay({ MODE: "development", OTHER: "x" }), true);
        assert.equal(reads, confirmedReads);
      },
    );

    await ledger.rowAsync(
      "same-turn confirmation serves 40 deliveries and next-turn edit refutes replay",
      async () => {
        const unstable = observe();
        assert.equal(
          replaysTerminalGeneration(unstable, 2, props),
          false,
          "a new pass grants a fresh attempt",
        );
        assert.equal(replaysTerminalGeneration(unstable, 1, props), true);
        const firstReads = reads;
        for (let delivery = 0; delivery < 40; delivery += 1)
          assert.equal(replaysTerminalGeneration(unstable, 1, props), true);
        assert.equal(
          reads,
          firstReads,
          "one stable environment confirmation serves the current turn",
        );
        await new Promise<void>((resolve) => setImmediate(resolve));
        fs.appendFileSync(fixture.file, "// changed actual input\n");
        assert.equal(
          replaysTerminalGeneration(unstable, undefined, {
            ...props,
            currentSource: fs.readFileSync(fixture.file, "utf8"),
          }),
          false,
        );
        const recovered = observe();
        assert.equal(
          replaysTerminalGeneration(recovered, 1, {
            ...props,
            currentSource: fs.readFileSync(fixture.file, "utf8"),
          }),
          true,
        );
      },
    );

    await ledger.rowAsync(
      "plugin workspace recovery observes source edits and refutes replay on tool edit",
      async () => {
        const sdk = path.join(root, "node_modules", "sdk");
        const tool = path.join(sdk, "bin", "go");
        const goSource = path.join(sdk, "runtime.go");
        fs.mkdirSync(path.dirname(tool), { recursive: true });
        fs.writeFileSync(tool, "original tool");
        fs.writeFileSync(goSource, "package runtime\n");
        const witness: PluginBuildEnvironmentWitness.Record = new Map();
        PluginBuildEnvironmentWitness.add(witness, tool);
        const workspace = { entries: [...witness] };
        const attemptedWorkspace = observe({
          ...fixture.good.result,
          workspaceReplayRequired: true,
          workspaceInputs: { [sdk]: workspace },
        });
        fs.appendFileSync(tool, " changed during capture");
        assert.equal(
          PluginBuildEnvironmentWitness.holds(workspace.entries),
          false,
        );
        const unstableWorkspace = createUnstableGenerationError(
          root,
          [createGenerationProofFailures()],
          {
            ...attemptedWorkspace.validation,
            cached: {
              ...attemptedWorkspace.validation.cached,
              result: {
                ...attemptedWorkspace.validation.cached.result,
                pluginSources: { [sdk]: "retired source tree state" },
              } as ITtscCompilerTransformation.ISuccess,
            },
          },
        );
        const workspaceProps = {
          ...props,
          currentSource: fs.readFileSync(fixture.file, "utf8"),
        };
        assert.equal(
          replaysTerminalGeneration(unstableWorkspace, 1, workspaceProps),
          true,
        );
        const reports: string[] = [];
        const listeners = new Map<
          string,
          (event: string, file: string | null) => void
        >();
        const observer = createInputObserver(
          ({ reload }) => reports.push(...reload),
          {
            watch: (watchRoot, listener) => {
              listeners.set(watchRoot, listener);
              return { close: () => void listeners.delete(watchRoot) };
            },
          },
        );
        observer.open(root, false);
        try {
          let deliveredWorkspace = false;
          const verify = (inputs: readonly TtscWatchInput[]) => {
            const input = inputs.find(({ file }) => file === sdk);
            const entries = input?.evidence?.workspace?.entries;
            assert.ok(entries);
            assert.notDeepEqual(entries, workspace.entries);
            assert.equal(PluginBuildEnvironmentWitness.holds(entries), true);
            assert.equal(
              input?.evidence?.state,
              undefined,
              "retired tree stays out of recovery",
            );
            deliveredWorkspace = true;
          };
          notifyRejectedGenerationInputs(
            {
              addWatchFiles: (inputs, failed) => {
                assert.equal(failed, true);
                verify(inputs);
                observer.replace(fixture.file, inputs, failed);
              },
              project: {
                register: ({ inputs }) => verify(inputs()),
                toolDirectory: path.join(
                  root,
                  "node_modules",
                  "recovery-record",
                ),
              },
            },
            unstableWorkspace,
            fixture.file,
            { consulted: [], filesystem, tsconfig: fixture.good.tsconfig },
          );
          assert.equal(deliveredWorkspace, true);
          assert.deepEqual(reports, [], "recovery is initially quiet");
          fs.appendFileSync(goSource, "// repaired source\n");
          for (const listener of listeners.values())
            listener("change", goSource);
          await observerWaves();
          assert.deepEqual(reports, [fixture.file]);
        } finally {
          await observer.dispose();
        }
        await new Promise<void>((resolve) => setImmediate(resolve));
        assert.equal(
          replaysTerminalGeneration(unstableWorkspace, 1, workspaceProps),
          true,
        );
        await new Promise<void>((resolve) => setImmediate(resolve));
        fs.appendFileSync(tool, " changed after terminal failure");
        assert.equal(
          replaysTerminalGeneration(unstableWorkspace, 1, workspaceProps),
          false,
        );
      },
    );

    ledger.throwIfFailed("terminal generation replay pass and frontier checks");
  } finally {
    resetTtscTransformCache(cache);
    fixture.dispose();
  }
}

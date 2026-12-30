import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { beginTtscTransformBuild } from "../../../../../packages/unplugin/src/core/transform/cache/beginTtscTransformBuild";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { replaysTerminalGeneration } from "../../../../../packages/unplugin/src/core/transform/cache/replaysTerminalGeneration";
import { resetTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/resetTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { envelopeDerivation } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeDerivation";
import { captureFailedGenerationInputStates } from "../../../../../packages/unplugin/src/core/transform/generation/captureFailedGenerationInputStates";
import { createGenerationProofFailures } from "../../../../../packages/unplugin/src/core/transform/generation/createGenerationProofFailures";
import { createUnstableGenerationError } from "../../../../../packages/unplugin/src/core/transform/generation/createUnstableGenerationError";
import { projectWalkFailureFingerprint } from "../../../../../packages/unplugin/src/core/transform/generation/projectWalkFailureFingerprint";
import { recordGenerationProofFailure } from "../../../../../packages/unplugin/src/core/transform/generation/recordGenerationProofFailure";
import { collectProjectInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/project/collectProjectInputSnapshot";
import { captureExternalInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/validation/captureExternalInputSnapshot";
import { compilerGraphInputProofFailures } from "../../../../../packages/unplugin/src/core/transform/validation/compilerGraphInputProofFailures";
import { walkSnapshotComplete } from "../../../../../packages/unplugin/src/core/transform/validation/walkSnapshotComplete";
import type { TtscWatchInput } from "../../../../../packages/unplugin/src/core/transform/watch/TtscWatchInput";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";
import { observeValidationUnitGeneration } from "../../internal/transform-project-cache/observeValidationUnitGeneration";

/**
 * Verifies terminal proof-failure formatting/truncation and failed-walk
 * recovery registration across passes.
 *
 * 1. Format and replay missing-content (12 paths -> 8 printed + 4 omitted),
 *    producer-candidate conflict, and external-output proof-missing failures.
 * 2. Refuse a project directory listing with `EIO`, verify one recovery
 *    registration per rejected delivery with current config evidence, then
 *    deliver cleanly from a repaired generation in the next pass.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises `compilerGraphInputProofFailures`, `captureExternalInputSnapshot`, `createUnstableGenerationError`, `replaysTerminalGeneration`, and `transformTtsc` over temporary files and scripted `EIO` reads.
 * @evidence contracts/testing.md#independent-expectations Exact formatted diagnostic messages, 8-witness truncation with 4 omitted, registration counts, and SHA-256 config hashes establish expectations independently.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts three proof-failure modes, unchanged vs edited proof input, same pass vs next pass, and failed walk vs repaired ready owner.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit over temporary directories owned by the fixture; resets caches and deletes temporary files in finally.
 */
export async function test_terminal_replay_formats_proof_failures_and_recovers_failed_walks(): Promise<void> {
  const fixture = createCachedDeliveryUnitFixture();
  const cache = createTtscTransformCache();
  const filesystem = transformFilesystem(cache);
  const root = path.dirname(path.dirname(fixture.file));
  const moduleFiles = [
    fixture.file,
    ...[1, 2, 3].map((index) => path.join(root, "src", "mod" + index + ".ts")),
  ];
  for (const file of moduleFiles.slice(1))
    fs.writeFileSync(file, "export const sibling = 1;\n");
  const dependencies = Array.from({ length: 12 }, (_, index) =>
    path.join(root, "node_modules", "dep" + index, "index.d.ts"),
  );
  for (const file of dependencies) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "export interface Input { value: number }\n");
  }
  const externalFiles = [0, 1].map((index) =>
    path.join(root, "node_modules", "external-source", "mod" + index + ".ts"),
  );
  fs.mkdirSync(path.dirname(externalFiles[0]!), { recursive: true });
  for (const file of externalFiles)
    fs.writeFileSync(file, "export const external = 1;\n");
  const candidate = path.join(root, "node_modules", "candidate", "index.ts");
  fs.mkdirSync(path.dirname(candidate), { recursive: true });
  fs.writeFileSync(path.join(path.dirname(candidate), "kept.txt"), "");
  const relative = (file: string) =>
    path.relative(root, file).split(path.sep).join("/");
  const moduleNames = moduleFiles.map(relative);
  const dependencyNames = dependencies.map(relative);
  const sha = (file: string) =>
    createHash("sha256").update(fs.readFileSync(file)).digest("hex");
  const props = {
    compilerEnvironment: {},
    currentFile: fixture.file,
    currentSource: fixture.source,
    filesystem,
  };

  const ledger = new TestFailureLedger();
  try {
    for (const mode of [
      "missing-content",
      "producer-candidate",
      "external-output",
    ] as const) {
      await ledger.rowAsync(`proof-failure mode: ${mode}`, async () => {
        const result: ITtscCompilerTransformation.ISuccess = {
          type: "success",
          typescript: Object.fromEntries(
            [
              ...moduleFiles,
              ...(mode === "external-output" ? externalFiles : []),
            ].map((file) => [relative(file), fs.readFileSync(file, "utf8")]),
          ),
          ...(mode === "external-output"
            ? {}
            : {
                graph: {
                  edges: Object.fromEntries(
                    moduleNames.map((name) => [
                      name,
                      mode === "missing-content" ? dependencyNames : [],
                    ]),
                  ),
                  globals: [],
                  configs: [],
                  inputHashes: Object.fromEntries(
                    moduleFiles.map((file) => [relative(file), sha(file)]),
                  ),
                  inputRealpaths: Object.fromEntries(
                    moduleFiles.map((file) => [
                      relative(file),
                      fs.realpathSync.native(file),
                    ]),
                  ),
                  ...(mode === "missing-content"
                    ? {
                        inputProofFailures: Object.fromEntries(
                          dependencyNames.map((name) => [
                            name,
                            "content-unavailable" as const,
                          ]),
                        ),
                      }
                    : {
                        candidates: {
                          [moduleNames[0]!]: [relative(candidate)],
                        },
                        inputObservations: {
                          [relative(candidate)]: { fileExists: false },
                        },
                        inputProofFailures: {
                          [relative(candidate)]: "file-exists-changed" as const,
                        },
                      }),
                },
              }),
        };
        const cached: TtscCachedProjectTransform = {
          authority: GenerationAuthority.INCOMPLETE,
          result,
          projectRoot: root,
          tsconfig: path.join(root, "tsconfig.json"),
          membershipPolicy: fixture.good.membershipPolicy,
          inputHashes: {},
        };
        TRANSFORM_RESULT_FILESYSTEM.set(result, filesystem);
        try {
          const identities = envelopeDerivation(cached).identityContext;
          const snapshot = collectProjectInputSnapshot(
            root,
            identities,
            filesystem,
            undefined,
            { policy: cached.membershipPolicy },
          );
          assert.equal(snapshot.complete, true);
          cached.inputHashes = snapshot.hashes;
          cached.projectDirectories = snapshot.projectDirectories;
          cached.authority = GenerationAuthority.REUSABLE;
          cached.externalInputPaths =
            mode === "external-output"
              ? externalFiles
              : mode === "missing-content"
                ? dependencies
                : [candidate];
          const collect = () =>
            mode === "external-output"
              ? captureExternalInputSnapshot(cached, externalFiles, undefined)
                  .failures
              : compilerGraphInputProofFailures(cached);
          const attempts = [collect(), collect()];
          const first = attempts[0]!;
          if (mode === "missing-content") {
            assert.deepEqual(
              first.entries,
              dependencies.slice(0, 8).map((file) => ({
                domain: "graph",
                kind: "proof-missing",
                detail: "content-unavailable",
                path: file,
              })),
            );
            assert.equal(first.omitted, 4);
          } else if (mode === "producer-candidate") {
            assert.deepEqual(first.entries, [
              {
                domain: "graph",
                kind: "proof-conflict",
                detail: "file-exists-changed",
                path: candidate,
              },
            ]);
            assert.equal(first.omitted, 0);
          } else {
            assert.deepEqual(
              first.entries,
              externalFiles.map((file) => ({
                domain: "external",
                kind: "graph-proof-missing",
                detail: undefined,
                path: file,
              })),
            );
            assert.equal(first.omitted, 0);
          }
          const validation = {
            cached,
            declaredInputs: undefined,
            inputStates: captureFailedGenerationInputStates(cached, first),
            projectInputHashes: snapshot.hashes,
            projectWalkComplete: walkSnapshotComplete(snapshot, undefined),
            projectWalkFailures: projectWalkFailureFingerprint(
              snapshot,
              undefined,
              root,
              identities,
            ),
          };
          const terminal = createUnstableGenerationError(
            root,
            attempts,
            validation,
          );
          const witnessLines =
            mode === "missing-content"
              ? dependencyNames
                  .slice(0, 8)
                  .map(
                    (name) =>
                      "    - graph/proof-missing: " +
                      JSON.stringify(name) +
                      ' (producer: "content-unavailable")',
                  )
              : mode === "producer-candidate"
                ? [
                    "    - graph/proof-conflict: " +
                      JSON.stringify(relative(candidate)) +
                      ' (producer: "file-exists-changed")',
                  ]
                : externalFiles.map(
                    (file) =>
                      "    - external/graph-proof-missing: " +
                      JSON.stringify(relative(file)),
                  );
          const omitted =
            mode === "missing-content"
              ? ["    - ... 4 additional witness(es) omitted"]
              : [];
          assert.equal(
            terminal.message,
            [
              "ttsc: could not capture a reusable transform generation after 2 attempts.",
              "  project: " + JSON.stringify(root),
              "  attempt 1:",
              ...witnessLines,
              ...omitted,
              "  attempt 2:",
              ...witnessLines,
              ...omitted,
              "  Stop writes to the listed inputs before compilation, or fix the producer that omitted or contradicted the listed proof.",
            ].join("\n"),
          );
          const owner: Promise<TtscCachedProjectTransform> =
            Promise.reject(terminal);
          void owner.catch(() => undefined);
          cache.set(fixture.key, owner);
          const deliveries =
            mode === "external-output"
              ? [moduleFiles[0]!, ...externalFiles, moduleFiles[1]!]
              : moduleFiles;
          const deliver = (file: string) =>
            fixture.api.transformTtsc(
              file,
              fs.readFileSync(file, "utf8") +
                (file === fixture.file ? "// in-memory overlay\n" : ""),
              fixture.options,
              undefined,
              cache,
            );
          for (let wave = 0; wave < 2; wave++) {
            const settled = await Promise.allSettled(deliveries.map(deliver));
            for (const entry of settled) {
              assert.equal(entry.status, "rejected");
              assert.equal((entry as PromiseRejectedResult).reason, terminal);
            }
            assert.equal(cache.get(fixture.key), owner);
          }
          assert.equal(
            replaysTerminalGeneration(terminal, 1, {
              ...props,
              currentSource: fs.readFileSync(fixture.file, "utf8"),
            }),
            false,
            "a later explicit pass permits a new attempt",
          );
          await new Promise<void>((resolve) => setImmediate(resolve));
          const editedInput =
            mode === "external-output"
              ? externalFiles[0]!
              : mode === "missing-content"
                ? dependencies[0]!
                : candidate;
          const previousBytes = fs.existsSync(editedInput)
            ? fs.readFileSync(editedInput)
            : undefined;
          try {
            fs.writeFileSync(
              editedInput,
              "export const actually_changed = 2;\n",
            );
            assert.equal(
              replaysTerminalGeneration(terminal, undefined, {
                ...props,
                currentSource: fs.readFileSync(fixture.file, "utf8"),
              }),
              false,
              "changed exact proof input authorizes retry without executing a new capture",
            );
            assert.equal(
              cache.get(fixture.key),
              owner,
              "selection alone does not fabricate a replacement owner",
            );
          } finally {
            if (previousBytes === undefined) fs.unlinkSync(editedInput);
            else fs.writeFileSync(editedInput, previousBytes);
          }
          cache.delete(fixture.key);
          assert.equal(
            cache.has(fixture.key),
            false,
            "explicit owner removal withdraws this retained verdict",
          );
        } finally {
          cache.delete(fixture.key);
          TRANSFORM_RESULT_FILESYSTEM.delete(result);
        }
      });
    }

    await ledger.rowAsync(
      "failed project walk registers recovery once per rejection and recovers on next pass",
      async () => {
        const transient = path.join(root, "src", "transient-recovery");
        fs.mkdirSync(transient);
        fs.writeFileSync(
          path.join(transient, "hidden.ts"),
          "export const hidden = true;\n",
        );
        let blocked = false;
        const recoveryCache = createTtscTransformCache({
          readdir: (directory) => {
            if (directory === transient && blocked) {
              throw Object.assign(
                new Error("authored directory observation refused"),
                { code: "EIO" },
              );
            }
            return fs.readdirSync(directory, { withFileTypes: true });
          },
        });
        const recoveryView = transformFilesystem(recoveryCache);
        const recoveryCode = "export const recoveredDelivery = true;\n";
        const recoveryResult: ITtscCompilerTransformation.ISuccess = {
          type: "success",
          typescript: Object.fromEntries(
            moduleFiles.map((file) => [relative(file), recoveryCode]),
          ),
          hostInputs: [path.join(root, "tsconfig.json")],
          hostInputHashes: {
            [path.join(root, "tsconfig.json")]: sha(
              path.join(root, "tsconfig.json"),
            ),
          },
          hostInputRealpaths: {
            [path.join(root, "tsconfig.json")]: fs.realpathSync.native(
              path.join(root, "tsconfig.json"),
            ),
          },
        };
        TRANSFORM_RESULT_FILESYSTEM.set(recoveryResult, recoveryView);
        try {
          const failedCached = observeValidationUnitGeneration(
            root,
            recoveryResult,
          );
          blocked = true;
          const identities = envelopeDerivation(failedCached).identityContext;
          const failedWalk = collectProjectInputSnapshot(
            root,
            identities,
            recoveryView,
            undefined,
            { policy: failedCached.membershipPolicy },
          );
          assert.equal(failedWalk.complete, false);
          assert.deepEqual(failedWalk.walkFailures, [
            { kind: "directory-read-failed", path: transient },
          ]);
          failedCached.inputHashes = failedWalk.hashes;
          failedCached.projectDirectories = failedWalk.projectDirectories;
          failedCached.authority = GenerationAuthority.INCOMPLETE;
          failedCached.deliveryEpoch = 1;
          const failures = createGenerationProofFailures();
          recordGenerationProofFailure(failures, {
            domain: "project",
            kind: "directory-read-failed",
            path: transient,
          });
          const rejection = createUnstableGenerationError(
            root,
            [failures, failures],
            {
              cached: failedCached,
              declaredInputs: undefined,
              inputStates: captureFailedGenerationInputStates(
                failedCached,
                failures,
              ),
              projectInputHashes: failedWalk.hashes,
              projectWalkComplete: walkSnapshotComplete(failedWalk, undefined),
              projectWalkFailures: projectWalkFailureFingerprint(
                failedWalk,
                undefined,
                root,
                identities,
              ),
            },
          );
          beginTtscTransformBuild(recoveryCache);
          const rejectedOwner: Promise<TtscCachedProjectTransform> =
            Promise.reject(rejection);
          void rejectedOwner.catch(() => undefined);
          recoveryCache.set(fixture.key, rejectedOwner);
          const registrations: {
            inputs: readonly TtscWatchInput[];
            failed: boolean | undefined;
          }[] = [];
          const deliverRecovery = (file: string) =>
            fixture.api.transformTtsc(
              file,
              fs.readFileSync(file, "utf8"),
              fixture.options,
              undefined,
              recoveryCache,
              {
                addWatchFiles: (inputs, failed) => {
                  registrations.push({ inputs, failed });
                },
              },
            );
          for (const file of moduleFiles.slice(0, 2)) {
            const before = registrations.length;
            await assert.rejects(
              () => deliverRecovery(file),
              (error) => error === rejection,
            );
            assert.equal(
              registrations.length,
              before + 1,
              "initial rejection and terminal replay each hand off once",
            );
            const registration = registrations.at(-1)!;
            assert.equal(registration.failed, true);
            const sourceInput = registration.inputs.find(
              (input) => input.file === file,
            );
            assert.ok(sourceInput);
            assert.equal(
              sourceInput.evidence,
              undefined,
              "failed source recovery carries no generation proof",
            );
            const configInput = registration.inputs.find(
              (input) => input.file === failedCached.tsconfig,
            );
            assert.ok(configInput?.evidence?.state);
            assert.equal(configInput.evidence.state.codec, "host");
            if (configInput.evidence.state.codec !== "host")
              throw new Error("Expected current config evidence");
            assert.equal(
              configInput.evidence.state.hash,
              sha(failedCached.tsconfig),
            );
            assert.equal(
              fs.realpathSync.native(configInput.evidence.identity),
              fs.realpathSync.native(failedCached.tsconfig),
            );
            assert.equal(recoveryCache.get(fixture.key), rejectedOwner);
          }
          blocked = false;
          beginTtscTransformBuild(recoveryCache);
          assert.equal(
            replaysTerminalGeneration(rejection, 2, {
              compilerEnvironment: {},
              currentFile: moduleFiles[0]!,
              currentSource: fs.readFileSync(moduleFiles[0]!, "utf8"),
              filesystem: recoveryView,
            }),
            false,
            "the next pass does not replay the old terminal verdict",
          );
          const repaired = observeValidationUnitGeneration(
            root,
            recoveryResult,
          );
          const repairedOwner = Promise.resolve(repaired);
          recoveryCache.set(fixture.key, repairedOwner);
          assert.equal(
            (await deliverRecovery(moduleFiles[0]!))?.code,
            recoveryCode,
          );
          assert.equal(registrations.length, 3);
          assert.notEqual(registrations.at(-1)!.failed, true);
          assert.equal(recoveryCache.get(fixture.key), repairedOwner);
        } finally {
          resetTtscTransformCache(recoveryCache);
          TRANSFORM_RESULT_FILESYSTEM.delete(recoveryResult);
          fs.rmSync(transient, { recursive: true, force: true });
        }
      },
    );

    ledger.throwIfFailed("terminal proof-failure formatting and walk recovery");
  } finally {
    resetTtscTransformCache(cache);
    fixture.dispose();
  }
}

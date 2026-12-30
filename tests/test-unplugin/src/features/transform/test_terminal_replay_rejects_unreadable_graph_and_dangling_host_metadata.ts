import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { GenerationAuthority } from "../../../../../packages/unplugin/src/core/transform/cache/GenerationAuthority";
import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { resetTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/resetTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { envelopeDerivation } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeDerivation";
import { captureFailedGenerationInputStates } from "../../../../../packages/unplugin/src/core/transform/generation/captureFailedGenerationInputStates";
import { createUnstableGenerationError } from "../../../../../packages/unplugin/src/core/transform/generation/createUnstableGenerationError";
import { projectWalkFailureFingerprint } from "../../../../../packages/unplugin/src/core/transform/generation/projectWalkFailureFingerprint";
import { collectProjectInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/project/collectProjectInputSnapshot";
import { captureExternalInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/validation/captureExternalInputSnapshot";
import { captureUniversalHostInputValidation } from "../../../../../packages/unplugin/src/core/transform/validation/captureUniversalHostInputValidation";
import { compilerGraphInputProofFailures } from "../../../../../packages/unplugin/src/core/transform/validation/compilerGraphInputProofFailures";
import { matchesUniversalHostInputs } from "../../../../../packages/unplugin/src/core/transform/validation/matchesUniversalHostInputs";
import { walkSnapshotComplete } from "../../../../../packages/unplugin/src/core/transform/validation/walkSnapshotComplete";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";

/**
 * Verifies unreadable graph inputs and dangling host symlinks never earn
 * metadata reuse authority and replay exact terminal errors when bytes appear.
 *
 * 1. Supply `EACCES` reads on a graph input under both `null` and recorded-SHA
 *    hashes; verify neither earns a signature and newly exposed bytes produce
 *    exact `graph/content-changed` terminal replay across two delivery waves.
 * 2. Create a dangling host symlink (`null` hash), verify initial deliveries keep
 *    `signature === undefined`, missing host config hashes report
 *    `host/content-proof-missing`, and exposed bytes under unchanged link
 *    metadata produce exact `host/content-changed` terminal replay.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises `compilerGraphInputProofFailures`, `captureExternalInputSnapshot`, `captureUniversalHostInputValidation`, `matchesUniversalHostInputs`, and `transformTtsc` with scripted read failures.
 * @evidence contracts/testing.md#independent-expectations Literal failure kinds, exact formatted diagnostic lines, unchanged stat tuples, and absent signature properties establish expectations independently.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts recorded `null` vs recorded SHA on unreadable graph files, absent vs present host config hashes, and unchanged symlink metadata before vs after bytes appear.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit over temporary directories owned by the fixture; cleans up caches, symlinks, and filesystem bindings in finally.
 */
export async function test_terminal_replay_rejects_unreadable_graph_and_dangling_host_metadata(): Promise<void> {
  const fixture = createCachedDeliveryUnitFixture();
  const root = path.dirname(path.dirname(fixture.file));
  const moduleFiles = [
    fixture.file,
    ...[1, 2, 3].map((index) => path.join(root, "src", "mod" + index + ".ts")),
  ];
  for (const file of moduleFiles.slice(1))
    fs.writeFileSync(file, "export const sibling = 1;\n");
  const unreadable = path.join(root, "node_modules", "dep0", "index.d.ts");
  fs.mkdirSync(path.dirname(unreadable), { recursive: true });
  fs.writeFileSync(unreadable, "export interface Input { value: number }\n");
  const relative = (file: string) =>
    path.relative(root, file).split(path.sep).join("/");
  const moduleNames = moduleFiles.map(relative);
  const sha = (file: string) =>
    createHash("sha256").update(fs.readFileSync(file)).digest("hex");

  const ledger = new TestFailureLedger();
  try {
    const nativeBytes = fs.readFileSync(unreadable);
    const contentMetadata = () => {
      const stat = fs.statSync(unreadable, { bigint: true });
      return [
        stat.dev,
        stat.ino,
        stat.size,
        stat.mtimeNs,
        stat.ctimeNs,
        stat.birthtimeNs,
      ];
    };
    const nativeMetadata = contentMetadata();
    const suppliedBytes = Buffer.from(
      "export interface Input { value: string }\n",
    );
    assert.notDeepEqual(suppliedBytes, nativeBytes);

    for (const recordedHash of [null, sha(unreadable)]) {
      await ledger.rowAsync(
        `unreadable graph input with recordedHash=${recordedHash === null ? "null" : "sha"}`,
        async () => {
          let denied = true;
          const deniedCache = createTtscTransformCache({
            readFile: (input) => {
              if (path.resolve(input) === unreadable) {
                if (denied) {
                  const error = new Error(
                    "authored unreadable graph input",
                  ) as NodeJS.ErrnoException;
                  error.code = "EACCES";
                  throw error;
                }
                return suppliedBytes;
              }
              return fs.readFileSync(input);
            },
          });
          const view = transformFilesystem(deniedCache);
          const cachedCode = "export const cachedGraphDelivery = true;\n";
          const result: ITtscCompilerTransformation.ISuccess = {
            type: "success",
            typescript: Object.fromEntries(
              moduleFiles.map((input) => [relative(input), cachedCode]),
            ),
            graph: {
              edges: Object.fromEntries(
                moduleNames.map((name) => [name, [relative(unreadable)]]),
              ),
              globals: [],
              configs: [],
              inputHashes: {
                ...Object.fromEntries(
                  moduleFiles.map((input) => [relative(input), sha(input)]),
                ),
                [relative(unreadable)]: recordedHash,
              },
              inputRealpaths: {
                ...Object.fromEntries(
                  moduleFiles.map((input) => [
                    relative(input),
                    fs.realpathSync.native(input),
                  ]),
                ),
                [relative(unreadable)]: fs.realpathSync.native(unreadable),
              },
            },
          };
          const cached: TtscCachedProjectTransform = {
            authority: GenerationAuthority.INCOMPLETE,
            result,
            projectRoot: root,
            tsconfig: path.join(root, "tsconfig.json"),
            membershipPolicy: fixture.good.membershipPolicy,
            inputHashes: {},
          };
          TRANSFORM_RESULT_FILESYSTEM.set(result, view);
          try {
            const identities = envelopeDerivation(cached).identityContext;
            const snapshot = collectProjectInputSnapshot(
              root,
              identities,
              view,
              undefined,
              { policy: cached.membershipPolicy },
            );
            assert.equal(snapshot.complete, true);
            cached.inputHashes = snapshot.hashes;
            cached.projectDirectories = snapshot.projectDirectories;
            cached.authority = GenerationAuthority.REUSABLE;
            cached.externalInputPaths = [unreadable];
            const contentChanged = [
              { domain: "graph", kind: "content-changed", path: unreadable },
            ];
            const initial = compilerGraphInputProofFailures(cached);
            assert.deepEqual(
              initial.entries,
              recordedHash === null ? [] : contentChanged,
            );
            const observed = captureExternalInputSnapshot(
              cached,
              [unreadable],
              undefined,
            );
            assert.equal(observed.complete, recordedHash === null);
            assert.equal(
              Object.hasOwn(observed.signatures, unreadable),
              false,
              "no unreadable content receives metadata reuse authority",
            );
            if (recordedHash === null) {
              cached.externalInputHashes = observed.hashes;
              cached.externalInputRealpaths = observed.realpaths;
              cached.externalInputObservations = observed.observations;
              const universal = captureUniversalHostInputValidation(
                cached,
                moduleFiles[0]!,
                {},
              );
              assert.ok(universal.validation);
              cached.hostInputValidation = universal.validation;
              const ready = Promise.resolve(cached);
              deniedCache.set(fixture.key, ready);
              for (const input of moduleFiles) {
                const source = fs.readFileSync(input, "utf8");
                const output = await fixture.api.transformTtsc(
                  input,
                  source,
                  fixture.options,
                  undefined,
                  deniedCache,
                );
                assert.notEqual(source, cachedCode);
                assert.equal(output?.code, cachedCode);
                assert.equal(deniedCache.get(fixture.key), ready);
              }
              assert.equal(
                Object.hasOwn(cached.externalInputSignatures ?? {}, unreadable),
                false,
                "successful deliveries still cannot promote unreadable content to a signature",
              );
              deniedCache.delete(fixture.key);
            }
            denied = false;
            assert.deepEqual(contentMetadata(), nativeMetadata);
            assert.deepEqual(fs.readFileSync(unreadable), nativeBytes);
            const attempts = [
              compilerGraphInputProofFailures(cached),
              compilerGraphInputProofFailures(cached),
            ];
            for (const attempt of attempts) {
              assert.deepEqual(attempt.entries, contentChanged);
              assert.equal(attempt.omitted, 0);
            }
            const terminal = createUnstableGenerationError(root, attempts, {
              cached,
              declaredInputs: undefined,
              inputStates: captureFailedGenerationInputStates(
                cached,
                attempts[0]!,
              ),
              projectInputHashes: snapshot.hashes,
              projectWalkComplete: walkSnapshotComplete(snapshot, undefined),
              projectWalkFailures: projectWalkFailureFingerprint(
                snapshot,
                undefined,
                root,
                identities,
              ),
            });
            const line =
              "    - graph/content-changed: " +
              JSON.stringify(relative(unreadable));
            assert.equal(
              terminal.message,
              [
                "ttsc: could not capture a reusable transform generation after 2 attempts.",
                "  project: " + JSON.stringify(root),
                "  attempt 1:",
                line,
                "  attempt 2:",
                line,
                "  Stop writes to the listed inputs before compilation, or fix the producer that omitted or contradicted the listed proof.",
              ].join("\n"),
            );
            const owner: Promise<TtscCachedProjectTransform> =
              Promise.reject(terminal);
            void owner.catch(() => undefined);
            deniedCache.set(fixture.key, owner);
            for (let wave = 0; wave < 2; ++wave) {
              const settled = await Promise.allSettled(
                moduleFiles.map((input) =>
                  fixture.api.transformTtsc(
                    input,
                    fs.readFileSync(input, "utf8"),
                    fixture.options,
                    undefined,
                    deniedCache,
                  ),
                ),
              );
              for (const entry of settled) {
                assert.equal(entry.status, "rejected");
                assert.equal((entry as PromiseRejectedResult).reason, terminal);
              }
              assert.equal(deniedCache.get(fixture.key), owner);
            }
            assert.equal(
              result.graph?.inputHashes?.[relative(unreadable)],
              recordedHash,
              "readability changes cannot rewrite the producer's recorded hash",
            );
          } finally {
            resetTtscTransformCache(deniedCache);
            TRANSFORM_RESULT_FILESYSTEM.delete(result);
          }
        },
      );
    }

    await ledger.rowAsync(
      "dangling host symlink rejects exposed bytes under unchanged link metadata",
      async () => {
        const unreadableHost = path.join(
          root,
          "node_modules",
          "host-input.json",
        );
        const absentHostTarget = path.join(
          root,
          "node_modules",
          "absent-host-target",
        );
        fs.symlinkSync(
          absentHostTarget,
          unreadableHost,
          process.platform === "win32" ? "junction" : "file",
        );
        assert.equal(fs.lstatSync(unreadableHost).isSymbolicLink(), true);
        assert.equal(fs.existsSync(absentHostTarget), false);
        assert.equal(fs.existsSync(unreadableHost), false);
        const hostMetadata = () => {
          const stat = fs.lstatSync(unreadableHost, { bigint: true });
          return [
            stat.dev,
            stat.ino,
            stat.size,
            stat.mtimeNs,
            stat.ctimeNs,
            stat.birthtimeNs,
          ];
        };
        const hostNativeMetadata = hostMetadata();
        let hostAppeared = false;
        const hostCache = createTtscTransformCache({
          readFile: (input) =>
            hostAppeared && path.resolve(input) === unreadableHost
              ? Buffer.from("{}\n")
              : fs.readFileSync(input),
        });
        const hostView = transformFilesystem(hostCache);
        const hostConfig = path.join(root, "tsconfig.json");
        const hostCode = "export const cachedHostDelivery = true;\n";
        const hostResult: ITtscCompilerTransformation.ISuccess = {
          type: "success",
          typescript: Object.fromEntries(
            moduleNames.map((name) => [name, hostCode]),
          ),
          hostInputs: [hostConfig, unreadableHost],
          hostInputHashes: {
            [hostConfig]: sha(hostConfig),
            [unreadableHost]: null,
          },
          hostInputRealpaths: {
            [hostConfig]: fs.realpathSync.native(hostConfig),
            [unreadableHost]: null,
          },
        };
        const hostCached: TtscCachedProjectTransform = {
          authority: GenerationAuthority.INCOMPLETE,
          result: hostResult,
          projectRoot: root,
          tsconfig: hostConfig,
          membershipPolicy: fixture.good.membershipPolicy,
          inputHashes: {},
        };
        TRANSFORM_RESULT_FILESYSTEM.set(hostResult, hostView);
        try {
          const identities = envelopeDerivation(hostCached).identityContext;
          const snapshot = collectProjectInputSnapshot(
            root,
            identities,
            hostView,
            undefined,
            { policy: hostCached.membershipPolicy },
          );
          assert.equal(snapshot.complete, true);
          hostCached.inputHashes = snapshot.hashes;
          hostCached.projectDirectories = snapshot.projectDirectories;
          hostCached.authority = GenerationAuthority.REUSABLE;
          const selected = [hostConfig, unreadableHost];
          const external = captureExternalInputSnapshot(
            hostCached,
            selected,
            undefined,
          );
          assert.equal(external.complete, true);
          hostCached.externalInputPaths = selected;
          hostCached.externalInputHashes = external.hashes;
          hostCached.externalInputRealpaths = external.realpaths;
          const admitted = captureUniversalHostInputValidation(
            hostCached,
            moduleFiles[0]!,
            {},
          );
          assert.deepEqual(admitted.failures.entries, []);
          assert.ok(admitted.validation);
          hostCached.hostInputValidation = admitted.validation;
          assert.equal(
            admitted.validation.entries.get(unreadableHost)?.readable,
            false,
          );
          assert.equal(
            admitted.validation.entries.get(unreadableHost)?.signature,
            undefined,
          );
          assert.equal(
            matchesUniversalHostInputs(hostCached, admitted.validation),
            true,
          );
          const missingConfigResult: ITtscCompilerTransformation.ISuccess = {
            ...hostResult,
            hostInputHashes: { [unreadableHost]: null },
          };
          TRANSFORM_RESULT_FILESYSTEM.set(missingConfigResult, hostView);
          try {
            assert.equal(
              Object.hasOwn(missingConfigResult.hostInputHashes!, hostConfig),
              false,
            );
            assert.equal(
              hostResult.hostInputHashes?.[hostConfig],
              sha(hostConfig),
            );
            const missing = captureUniversalHostInputValidation(
              { ...hostCached, result: missingConfigResult },
              moduleFiles[0]!,
              {},
            );
            assert.equal(missing.validation, undefined);
            assert.deepEqual(missing.failures.entries, [
              {
                domain: "host",
                kind: "content-proof-missing",
                path: hostConfig,
              },
            ]);
            assert.equal(missing.failures.omitted, 0);
          } finally {
            TRANSFORM_RESULT_FILESYSTEM.delete(missingConfigResult);
          }
          const ready = Promise.resolve(hostCached);
          hostCache.set(fixture.key, ready);
          for (const input of moduleFiles) {
            assert.equal(
              (
                await fixture.api.transformTtsc(
                  input,
                  fs.readFileSync(input, "utf8"),
                  fixture.options,
                  undefined,
                  hostCache,
                )
              )?.code,
              hostCode,
            );
            assert.equal(hostCache.get(fixture.key), ready);
          }
          assert.equal(
            admitted.validation.entries.get(unreadableHost)?.signature,
            undefined,
          );
          hostCache.delete(fixture.key);
          hostAppeared = true;
          assert.deepEqual(hostMetadata(), hostNativeMetadata);
          assert.equal(fs.existsSync(absentHostTarget), false);
          assert.equal(fs.existsSync(unreadableHost), false);
          assert.equal(
            matchesUniversalHostInputs(hostCached, admitted.validation),
            false,
            "unchanged dangling-link metadata cannot replace the host content comparison",
          );
          const attempts = [
            captureUniversalHostInputValidation(hostCached, moduleFiles[0]!, {})
              .failures,
            captureUniversalHostInputValidation(hostCached, moduleFiles[0]!, {})
              .failures,
          ];
          for (const attempt of attempts) {
            assert.deepEqual(attempt.entries, [
              { domain: "host", kind: "content-changed", path: unreadableHost },
            ]);
            assert.equal(attempt.omitted, 0);
          }
          const terminal = createUnstableGenerationError(root, attempts, {
            cached: hostCached,
            declaredInputs: undefined,
            inputStates: captureFailedGenerationInputStates(
              hostCached,
              attempts[0]!,
            ),
            projectInputHashes: snapshot.hashes,
            projectWalkComplete: walkSnapshotComplete(snapshot, undefined),
            projectWalkFailures: projectWalkFailureFingerprint(
              snapshot,
              undefined,
              root,
              identities,
            ),
          });
          const line =
            "    - host/content-changed: " +
            JSON.stringify(relative(unreadableHost));
          assert.equal(
            terminal.message,
            [
              "ttsc: could not capture a reusable transform generation after 2 attempts.",
              "  project: " + JSON.stringify(root),
              "  attempt 1:",
              line,
              "  attempt 2:",
              line,
              "  Stop writes to the listed inputs before compilation, or fix the producer that omitted or contradicted the listed proof.",
            ].join("\n"),
          );
          const rejected: Promise<TtscCachedProjectTransform> =
            Promise.reject(terminal);
          void rejected.catch(() => undefined);
          hostCache.set(fixture.key, rejected);
          for (let wave = 0; wave < 2; wave++) {
            const settled = await Promise.allSettled(
              moduleFiles.map((input) =>
                fixture.api.transformTtsc(
                  input,
                  fs.readFileSync(input, "utf8"),
                  fixture.options,
                  undefined,
                  hostCache,
                ),
              ),
            );
            for (const entry of settled) {
              assert.equal(entry.status, "rejected");
              assert.equal((entry as PromiseRejectedResult).reason, terminal);
            }
            assert.equal(hostCache.get(fixture.key), rejected);
          }
          assert.equal(hostResult.hostInputHashes?.[unreadableHost], null);
          assert.deepEqual(hostMetadata(), hostNativeMetadata);
        } finally {
          resetTtscTransformCache(hostCache);
          TRANSFORM_RESULT_FILESYSTEM.delete(hostResult);
          fs.rmSync(unreadableHost, { recursive: true, force: true });
        }
      },
    );

    ledger.throwIfFailed(
      "unreadable graph and dangling host metadata terminal replay",
    );
  } finally {
    fixture.dispose();
  }
}

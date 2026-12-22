import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { envelopeDerivation } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeDerivation";
import { matchesCachedExternalInputs } from "../../../../../packages/unplugin/src/core/transform/validation/matchesCachedExternalInputs";
import { matchesProvenInput } from "../../../../../packages/unplugin/src/core/transform/validation/matchesProvenInput";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";
import { observeValidationUnitGeneration } from "../../internal/transform-project-cache/observeValidationUnitGeneration";

/**
 * Verifies an absent resolution candidate no notification covers costs one
 * metadata probe per proof, and still evicts once something appears there
 * (samchon/ttsc#1966).
 *
 * Module resolution records the candidates it tried and found missing. Below a
 * pnpm dependency link no watcher covers them, so every cached delivery used to
 * replay each one with a failing `lstat`, `stat` and second `lstat`.
 *
 * 1. Record a missing file candidate, a missing directory candidate and a
 *    candidate whose recorded facts all mean missing, then one with a recorded
 *    real path.
 * 2. Prove them through the narrow and the complete external validators, counting
 *    filesystem calls on the candidate paths.
 * 3. Create a file and a directory at the candidates and expect rejection, except
 *    for a directory at a `fileExists: false` candidate.
 *
 * @evidence contracts/testing.md#behavioral-verification The production validators matchesProvenInput and matchesCachedExternalInputs prove real missing and present paths through the cache filesystem seam.
 * @evidence contracts/testing.md#independent-expectations The missing state is created by the fixture, one probe per candidate per proof is the authored bound, and real file and directory creation supplies independent present states.
 * @evidence contracts/testing.md#distinguishing-cases Missing file, missing directory and all-missing-facts candidates contrast with a recorded real path that keeps the replay, a created file, a created directory and a directory where only fileExists false was recorded.
 * @evidence contracts/testing.md#execution-ownership Unit test: production validators run in process over a temporary project; no watcher, compiler or host runs.
 */
export function test_absent_candidate_costs_one_metadata_probe(): void {
  const fixture = createCachedDeliveryUnitFixture();
  const root = path.dirname(path.dirname(fixture.file));
  const absentFile = path.join(root, "node_modules", "dep", "stream.ts");
  const absentDirectory = path.join(root, "node_modules", "dep", "stream");
  const absentAll = path.join(root, "node_modules", "dep", "index.d.ts");
  const candidates = [absentFile, absentDirectory, absentAll];
  fs.mkdirSync(path.join(root, "node_modules", "dep"), { recursive: true });
  // A name of its own answers the directory's case policy without a process.
  fs.writeFileSync(path.join(root, "node_modules", "dep", "kept.txt"), "");
  let probes = 0;
  const counted = (file: string) => {
    if (candidates.includes(file)) ++probes;
  };
  const filesystem = transformFilesystem(
    createTtscTransformCache({
      lstat(file) {
        counted(file);
        return fs.lstatSync(file, { bigint: true });
      },
      stat(file) {
        counted(file);
        return fs.statSync(file);
      },
      statBigInt(file) {
        counted(file);
        return fs.statSync(file, { bigint: true });
      },
      realpath(file) {
        counted(file);
        return fs.realpathSync.native(file);
      },
      readFile(file) {
        counted(file);
        return fs.readFileSync(file);
      },
    }),
  );
  const result = { ...fixture.good.result };
  TRANSFORM_RESULT_FILESYSTEM.set(result, filesystem);
  try {
    const cached = observeValidationUnitGeneration(root, result);
    cached.externalInputPaths = [...candidates];
    cached.externalInputObservations = {
      [absentFile]: { fileExists: false },
      [absentDirectory]: { directoryExists: false },
      [absentAll]: {
        fileExists: false,
        readFile: { ok: false },
        stat: "missing",
      },
    };
    const state = envelopeDerivation(cached);
    const narrow = () =>
      candidates.every((file) => matchesProvenInput(cached, state, file));
    const complete = () => matchesCachedExternalInputs(cached).matches;

    // 1-2. Missing candidates cost one probe each in both validators.
    probes = 0;
    assert.equal(narrow(), true);
    assert.equal(probes, candidates.length, "narrow: one probe each");
    probes = 0;
    assert.equal(complete(), true);
    assert.equal(probes, candidates.length, "complete: one probe each");

    // A recorded real path keeps the full replay: the compiler answers a
    // missing path's real-path query with its own spelling.
    cached.externalInputObservations[absentAll] = {
      fileExists: false,
      realpath: { ok: true, path: absentAll },
    };
    probes = 0;
    assert.equal(matchesProvenInput(cached, state, absentAll), true);
    assert.ok(probes > 1, "a recorded real path is replayed");

    // 3. Something appearing at a candidate is a change.
    fs.writeFileSync(absentFile, "export {};\n");
    assert.equal(matchesProvenInput(cached, state, absentFile), false);
    assert.equal(complete(), false);
    fs.rmSync(absentFile);
    fs.mkdirSync(absentDirectory);
    assert.equal(matchesProvenInput(cached, state, absentDirectory), false);
    fs.rmdirSync(absentDirectory);
    fs.mkdirSync(absentFile);
    assert.equal(
      matchesProvenInput(cached, state, absentFile),
      true,
      "a directory keeps fileExists: false",
    );
  } finally {
    fixture.dispose();
  }
}

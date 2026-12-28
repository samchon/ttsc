import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { DiscoveryManifestProjection } from "../../../../../packages/ttsc/src/plugin/internal/load/DiscoveryManifestProjection";
import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import type { TtscCachedProjectTransform } from "../../../../../packages/unplugin/src/core/transform/cache/TtscCachedProjectTransform";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { TRANSFORM_CLOCK_REFERENCE_DIRECTORIES } from "../../../../../packages/unplugin/src/core/transform/clock/TRANSFORM_CLOCK_REFERENCE_DIRECTORIES";
import { filesystemClockReferences } from "../../../../../packages/unplugin/src/core/transform/clock/filesystemClockReferences";
import { derivationIdentity } from "../../../../../packages/unplugin/src/core/transform/envelope/derivationIdentity";
import { envelopeDerivation } from "../../../../../packages/unplugin/src/core/transform/envelope/envelopeDerivation";
import { createHostPathIdentityContext } from "../../../../../packages/unplugin/src/core/transform/filesystem/createHostPathIdentityContext";
import { InputStateHash } from "../../../../../packages/unplugin/src/core/transform/inputs/InputStateHash";
import { discoveryManifestHolds } from "../../../../../packages/unplugin/src/core/transform/inputs/discoveryManifestHolds";
import { hostInputStateHash } from "../../../../../packages/unplugin/src/core/transform/inputs/hostInputStateHash";
import { inputMetadataEvidence } from "../../../../../packages/unplugin/src/core/transform/inputs/inputMetadataEvidence";
import { pluginSourceHolds } from "../../../../../packages/unplugin/src/core/transform/inputs/pluginSourceHolds";
import { sameHostInputRealpath } from "../../../../../packages/unplugin/src/core/transform/inputs/sameHostInputRealpath";
import type { TtscProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscProjectMutationTracker";
import { MISSING_INPUT_STATE } from "../../../../../packages/unplugin/src/core/transform/validation/MISSING_INPUT_STATE";
import { TtscInputLocations } from "../../../../../packages/unplugin/src/core/transform/validation/TtscInputLocations";
import { inheritedGraphTextHash } from "../../../../../packages/unplugin/src/core/transform/validation/inheritedGraphTextHash";
import { matchesCachedExternalInputs } from "../../../../../packages/unplugin/src/core/transform/validation/matchesCachedExternalInputs";
import { matchesCachedSource } from "../../../../../packages/unplugin/src/core/transform/validation/matchesCachedSource";
import { matchesCompleteInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/validation/matchesCompleteInputSnapshot";
import { matchesExternalInputRealpaths } from "../../../../../packages/unplugin/src/core/transform/validation/matchesExternalInputRealpaths";
import { matchesProjectWalkSnapshot } from "../../../../../packages/unplugin/src/core/transform/validation/matchesProjectWalkSnapshot";
import { matchesProvenInput } from "../../../../../packages/unplugin/src/core/transform/validation/matchesProvenInput";
import { sameHashes } from "../../../../../packages/unplugin/src/core/transform/validation/sameHashes";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { observeValidationUnitGeneration } from "../../internal/transform-project-cache/observeValidationUnitGeneration";

/**
 * Verifies the proof of an input reads the disk exactly when a cheaper fact no
 * longer stands for it.
 *
 * A quiet watch, an unchanged stamp and a shared read each save work only while
 * they prove something. A shortcut that outlived its fact would deliver output
 * of an old input, and one that ended early would read every file again.
 *
 * 1. Record a generation with a dependency, a link to it and an absent candidate.
 * 2. Let one stamp, watch, location or recorded fact end at a time, and compare
 *    the answer and the reads.
 * 3. Withdraw each member that a complete proof needs.
 *
 * @evidence contracts/testing.md#behavioral-verification Each validator judges a generation observed from real files through a view that counts its reads.
 * @evidence contracts/testing.md#independent-expectations The unit knows which file exists and which fact it moved, and it derives digests from the files themselves.
 * @evidence contracts/testing.md#distinguishing-cases Every accepted state stands beside the same state with one fact moved.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over temporary projects. Watches are authored and no compiler runs.
 */
export function test_input_proof_reads_the_disk_when_its_shortcut_ends(): void {
  const ledger = new TestFailureLedger();
  const setup = () => {
    const root = TestProject.physicalPath(
      TestProject.createProject({
        "tsconfig.json": '{"include":["src"]}',
        "src/main.ts": "export {};\n",
        "node_modules/dep/index.d.ts": "export {};\n",
      }),
    );
    const main = path.join(root, "src", "main.ts");
    const dependency = path.join(root, "node_modules", "dep", "index.d.ts");
    fs.symlinkSync(
      path.dirname(dependency),
      path.join(root, "node_modules", "link"),
      process.platform === "win32" ? "junction" : "dir",
    );
    const linked = path.join(root, "node_modules", "link", "index.d.ts");
    const absent = path.join(root, "node_modules", "dep", "absent.ts");
    let reads = 0;
    let probes = 0;
    const filesystem = transformFilesystem(
      createTtscTransformCache({
        caseSensitive: () => true,
        lstat: (file) => {
          if (file === absent) probes += 1;
          return fs.lstatSync(file, { bigint: true });
        },
        readFile: (file) => {
          if (file === dependency || file === linked) reads += 1;
          return fs.readFileSync(file);
        },
      }),
    );
    const result: ITtscCompilerTransformation.ISuccess = {
      type: "success",
      typescript: { "src/main.ts": "export {};\n" },
    };
    TRANSFORM_RESULT_FILESYSTEM.set(result, filesystem);
    const cached = observeValidationUnitGeneration(root, result);
    TRANSFORM_CLOCK_REFERENCE_DIRECTORIES.set(
      cached,
      TestProject.tmpdir("ttsc-input-proof-clock-"),
    );
    const state = envelopeDerivation(cached);
    return {
      absent,
      cached,
      count: (action: () => unknown): [unknown, number, number] => {
        reads = probes = 0;
        return [action(), reads, probes];
      },
      dependency,
      filesystem,
      identity: (file: string) => derivationIdentity(state, file),
      linked,
      main,
      root,
      /** Let every stamp of this unit lie before the clock of its disk. */
      settle: () =>
        filesystemClockReferences(filesystem).set(
          fs.lstatSync(dependency, { bigint: true }).dev,
          BigInt(Date.now() + 3_600_000) * 1_000_000n,
        ),
      signature: (file: string) =>
        inputMetadataEvidence(file, filesystem)!.signature,
      state,
    };
  };
  type Setup = ReturnType<typeof setup>;
  const quiet = (covered: string): TtscProjectMutationTracker => ({
    changes: new Set<string>(),
    changesOmitted: false,
    close: () => undefined,
    contentAuthoritative: true,
    covered: new Set([covered]),
    failed: false,
    membershipChanged: false,
    unverified: false,
  });

  ledger.row("a stamp that moved over a predicate that holds", () => {
    const { cached, dependency, settle, signature } = setup();
    cached.externalInputPaths = [dependency];
    cached.externalInputObservations = { [dependency]: { fileExists: true } };
    cached.externalInputSignatures = { [dependency]: "an older stamp" };
    assert.deepEqual(
      matchesCachedExternalInputs(cached),
      { matches: true, signatures: {} },
      "a stamp that the clock cannot date is not kept",
    );
    settle();
    assert.deepEqual(matchesCachedExternalInputs(cached), {
      matches: true,
      signatures: { [dependency]: signature(dependency) },
    });
    fs.rmSync(dependency);
    assert.equal(matchesCachedExternalInputs(cached).matches, false);
  });
  ledger.row("two spellings of one file", () => {
    const { cached, count, dependency, filesystem, identity, linked } = setup();
    const hash = hostInputStateHash(dependency, filesystem)!;
    cached.externalInputPaths = [dependency, linked];
    cached.externalInputHashes = {
      [identity(dependency)]: hash,
      [identity(linked)]: hash,
    };
    cached.externalInputRealpaths = {};
    const matches = () => matchesCachedExternalInputs(cached).matches;
    assert.deepEqual(count(matches), [true, 1, 0], "one read serves both");
    fs.writeFileSync(dependency, "export const changed = 1;\n");
    assert.equal(matches(), false);
  });
  for (const [title, record] of [
    [
      "an absent candidate of the compiler",
      ({ absent, cached }: Setup) => {
        cached.externalInputObservations = { [absent]: { fileExists: false } };
      },
    ],
    [
      "an absent input of the host",
      ({ absent, cached, identity }: Setup) => {
        cached.externalInputHashes = {
          [identity(absent)]: MISSING_INPUT_STATE,
        };
      },
    ],
  ] as const)
    ledger.row(title, () => {
      const observed = setup();
      const { absent, cached, count, state } = observed;
      record(observed);
      const matches = () => matchesProvenInput(cached, state, absent);
      const tracker = quiet(absent);
      cached.candidateMutationTracker = tracker;
      assert.deepEqual(count(matches), [true, 0, 0], "the watch is quiet");
      fs.writeFileSync(absent, "export {};\n");
      tracker.changes.add(absent);
      assert.equal(matches(), false, "the watch reported it");
    });
  ledger.row("an input that the generation does not know", () => {
    const { cached, dependency, state } = setup();
    assert.equal(matchesProvenInput(cached, state, dependency), false);
  });

  ledger.row("a location whose folder is gone", () => {
    const { cached, root } = setup();
    const known = path.join(root, "gone", "known.ts");
    const other = path.join(root, "gone", "other.ts");
    cached.externalInputObservations = {
      [known]: { realpath: { ok: true, path: known } },
    };
    const locations = new TtscInputLocations(cached);
    assert.equal(locations.recorded(known), known);
    assert.equal(locations.holds(known, known), true);
    assert.equal(locations.holds(known, other), false);
    assert.equal(locations.holds(other, other), false);
    delete cached.externalInputRealpaths;
    assert.equal(locations.recorded(other), undefined);
  });
  ledger.row("the location of an absent input", () => {
    const { absent, cached, dependency, identity } = setup();
    cached.externalInputPaths = [absent];
    cached.externalInputRealpaths = { [identity(absent)]: null };
    assert.equal(matchesExternalInputRealpaths(cached), true);
    cached.externalInputRealpaths = { [identity(absent)]: dependency };
    assert.equal(matchesExternalInputRealpaths(cached), false);
  });
  ledger.row("two spellings of one location", () => {
    const { filesystem, root } = setup();
    const identities = createHostPathIdentityContext(filesystem);
    const same = (recorded: string, current: string) =>
      sameHostInputRealpath(recorded, current, identities, filesystem);
    const file = path.join(root, "src", "main.ts");
    const detour = `${root}/node_modules/../src/main.ts`;
    assert.equal(same(detour, file), true);
    assert.equal(same(`${file}\0`, file), false);
  });

  ledger.row("a complete proof", () => {
    const { cached, dependency, main } = setup();
    const complete = () => matchesCompleteInputSnapshot(cached);
    const single = () =>
      matchesCachedSource(cached, main, "export {};\n", undefined);
    assert.equal(complete(), true);
    assert.equal(single(), true);
    cached.directExternalInputs = [dependency];
    assert.equal(complete(), false, "a direct input has no recorded state");
    assert.equal(single(), false);
    delete cached.directExternalInputs;
    assert.notEqual(matchesProjectWalkSnapshot(cached), undefined);
    delete cached.projectDirectories;
    assert.equal(matchesProjectWalkSnapshot(cached), undefined);
    assert.equal(complete(), false, "no walk was recorded");
  });
  ledger.row("the text of an earlier generation", () => {
    const { cached, dependency, filesystem, identity, settle, signature } =
      setup();
    settle();
    const inherited = () =>
      inheritedGraphTextHash(
        cached,
        dependency,
        inputMetadataEvidence(dependency, filesystem),
      );
    const key = identity(dependency);
    cached.externalInputHashes = { [key]: "digest" };
    cached.externalInputSignatures = { [dependency]: signature(dependency) };
    cached.externalInputRealpaths = {};
    assert.equal(inherited(), undefined, "the host read other bytes");
    cached.externalInputRealpaths = { [key]: dependency };
    assert.equal(inherited(), "digest");
    cached.externalInputHashes = { [key]: InputStateHash.directory };
    assert.equal(inherited(), undefined, "a folder has no text");
  });
  ledger.row("two walks", () => {
    assert.equal(sameHashes({ a: "1" }, { a: "1" }), true);
    assert.equal(sameHashes({ a: "1" }, { a: "1", b: "2" }), false);
    assert.equal(sameHashes({ a: "1" }, { b: "1" }), false);
  });

  ledger.row("a manifest of the plugin discovery", () => {
    const root = TestProject.createProject({
      "package.json": '{"name":"fixture","version":"1.0.0"}',
    });
    const manifest = path.join(root, "package.json");
    const holds = (
      result: Pick<
        ITtscCompilerTransformation.ISuccess,
        "discoveryManifestProjections"
      >,
    ) =>
      discoveryManifestHolds(
        { type: "success", typescript: {}, ...result },
        manifest,
      );
    const discoveryManifestProjections = {
      [manifest]: DiscoveryManifestProjection.of(fs.readFileSync(manifest))!,
    };
    fs.writeFileSync(manifest, '{"name":"fixture","version":"2.0.0"}');
    assert.equal(holds({ discoveryManifestProjections }), true);
    assert.equal(holds({}), false);
    assert.equal(
      discoveryManifestHolds({ type: "exception", error: "" }, manifest),
      false,
    );
    fs.rmSync(manifest);
    assert.equal(holds({ discoveryManifestProjections }), false);
  });
  ledger.row("a plugin source that is gone", () => {
    const { filesystem, root } = setup();
    assert.equal(
      pluginSourceHolds(path.join(root, "gone"), "state", filesystem, {
        environment: "environment",
      }),
      false,
    );
  });
  ledger.throwIfFailed("a proof used a fact that no longer stood");
}

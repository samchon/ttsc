import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import type { ITtscCompilerTransformation } from "ttsc";

import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { TRANSFORM_CLOCK_REFERENCE_DIRECTORIES } from "../../../../../packages/unplugin/src/core/transform/clock/TRANSFORM_CLOCK_REFERENCE_DIRECTORIES";
import type { TtscDeliveryFrontier } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscDeliveryFrontier";
import type { TtscProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscProjectMutationTracker";
import { settleProjectMutationEvents } from "../../../../../packages/unplugin/src/core/transform/tracker/settleProjectMutationEvents";
import { TtscGenerationProof } from "../../../../../packages/unplugin/src/core/transform/validation/TtscGenerationProof";
import { matchesCachedSource } from "../../../../../packages/unplugin/src/core/transform/validation/matchesCachedSource";
import { matchesNarrowPersistentInputs } from "../../../../../packages/unplugin/src/core/transform/validation/matchesNarrowPersistentInputs";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";
import { observeValidationUnitGeneration } from "../../internal/transform-project-cache/observeValidationUnitGeneration";

/**
 * Verifies a retained type error is proven by quiet watchers without a project
 * walk, and that concurrent deliveries of one drain round share one walk when
 * the watchers cannot prove it.
 *
 * A failed generation always took the complete proof, which walks the project,
 * even while no watcher reported a change; and a round member whose host
 * tracker vouched for an external input left the walk unshared, so each member
 * of the round walked again (samchon/ttsc#2169).
 *
 * 1. Observe a failed generation of two modules that import one external
 *    declaration, with quiet authoritative trackers, and deliver each module in
 *    its own round and once more: require every delivery accepted and no walk.
 *    Leave one module out of coverage, then under an unproven watch: require
 *    both still accepted without a walk. Record an event outside the walk and
 *    deliver twice, the second under an equal but new unproven set: require the
 *    second delivery to compare no input with either, and a new change set of
 *    the same size to be compared again; the narrow proof likewise compares a
 *    host event once.
 * 2. Withdraw the project tracker's content authority, deliver both modules in one
 *    round with grouped host coverage of the declaration: require one walk.
 * 3. Report an edit of a module on the authoritative tracker, then edit a module
 *    no tracker reports: require each delivery rejected, including while the
 *    edited module is uncovered, below an unproven watch, or tied by the
 *    tracker's identity to an event outside the walk.
 *
 * @evidence contracts/testing.md#behavioral-verification The production settleProjectMutationEvents forms each round, matchesNarrowPersistentInputs proves one module, and matchesCachedSource decides each delivery of a failure envelope over real files, with walks counted on the cache filesystem seam.
 * @evidence contracts/testing.md#independent-expectations Zero walks while the watchers are quiet, one per round otherwise, and a rejection after a real edit follow from the issue's acceptance criteria, not from the validators.
 * @evidence contracts/testing.md#distinguishing-cases Quiet authoritative watchers, a round without content authority, an edit the watcher reports, an edit only the walk can find, and edits of an uncovered input or one below an unproven watch take different paths.
 * @evidence contracts/testing.md#execution-ownership Unit test: literal tracker records drain through the production fallback in process; no watcher, compiler or host runs, and the runner owns the temporary roots.
 */
export async function test_retained_failure_is_proven_without_a_walk(): Promise<void> {
  const root = TestProject.tmpdir("ttsc-retained-failure-");
  const main = path.join(root, "src", "main.ts");
  const second = path.join(root, "src", "second.ts");
  const sources: Record<string, string> = {
    [main]: 'export const value: number = "text";\n',
    [second]: "export const second = 2;\n",
  };
  const external = path.join(root, "node_modules", "external", "index.d.ts");
  TestProject.writeFiles(root, {
    "tsconfig.json": '{"include":["src"]}',
    "src/main.ts": sources[main]!,
    "src/second.ts": sources[second]!,
    "node_modules/external/index.d.ts": "export declare const value: 1;\n",
  });
  for (const file of [main, second, external])
    fs.utimesSync(file, new Date(0), new Date(0));
  nextFilesystemTick();
  let walks = 0;
  let overlaps = 0;
  const filesystem = transformFilesystem(
    createTtscTransformCache({
      readdir(directory) {
        if (directory === path.join(root, "src")) ++walks;
        return fs.readdirSync(directory, { withFileTypes: true });
      },
    }),
  );
  const result: ITtscCompilerTransformation.IFailure = {
    type: "failure",
    typescript: {},
    diagnostics: [
      {
        category: "error",
        code: 2322,
        file: "src/main.ts",
        line: 1,
        character: 14,
        messageText: "Type 'string' is not assignable to type 'number'.",
      },
    ],
    graph: {
      edges: { "src/main.ts": [external], "src/second.ts": [external] },
      configs: [],
      globals: [],
    },
  };
  TRANSFORM_RESULT_FILESYSTEM.set(result, filesystem);
  const tracker = (covered: string[]): TtscProjectMutationTracker => ({
    changes: new Set<string>(),
    changesOmitted: false,
    close: () => undefined,
    contentAuthoritative: true,
    covered: new Set(covered),
    failed: false,
    membershipChanged: false,
    unverified: false,
  });
  const cached = observeValidationUnitGeneration(root, result);
  walks = 0; // The observation above is the capture's walk.
  TRANSFORM_CLOCK_REFERENCE_DIRECTORIES.set(
    cached,
    TestProject.tmpdir("ttsc-retained-failure-clock-"),
  );
  const project = tracker([main, second]);
  cached.projectMutationTracker = project;
  cached.hostInputMutationTracker = tracker([external]);
  const deliver = (file: string, frontier: TtscDeliveryFrontier) =>
    matchesCachedSource(cached, file, sources[file]!, undefined, {
      ...TtscGenerationProof.create(cached, file, undefined, true),
      frontier,
    });

  // 1. Quiet authoritative watchers prove the failure without a walk.
  for (const file of [main, second, main])
    assert.equal(
      deliver(file, await settleProjectMutationEvents(cached)),
      true,
      `quiet watchers keep the failure for ${path.basename(file)}`,
    );
  assert.equal(walks, 0, "no delivery walks while the watchers are quiet");
  // Silence stands only for named coverage below a delivering watch; the rest
  // is proven by its own recorded state, still without a walk.
  project.covered = new Set([main]);
  assert.equal(deliver(main, await settleProjectMutationEvents(cached)), true);
  project.covered = new Set([main, second]);
  project.unproven = new Set([path.join(root, "src")]);
  assert.equal(deliver(main, await settleProjectMutationEvents(cached)), true);
  project.unproven = undefined;
  assert.equal(walks, 0, "uncovered inputs are proven without a walk");
  // An event the walk never enters withdraws no input's silence.
  project.overlaps = (input, changed) => {
    ++overlaps;
    return input === changed;
  };
  const readme = path.join(root, "README.md");
  project.changes.add(readme);
  project.unproven = new Set([path.join(root, "lib")]);
  assert.equal(deliver(main, await settleProjectMutationEvents(cached)), true);
  overlaps = 0;
  // Every drain replaces the unproven set, even with the same members.
  project.unproven = new Set([path.join(root, "lib")]);
  assert.equal(deliver(main, await settleProjectMutationEvents(cached)), true);
  assert.equal(overlaps, 0, "a heard event is compared once per tracker state");
  project.changes = new Set([path.join(root, "NOTES.md")]);
  assert.equal(deliver(main, await settleProjectMutationEvents(cached)), true);
  assert.notEqual(overlaps, 0, "a new change set is compared again");
  // The narrow proof, too, withdraws only what a heard event overlaps.
  const host = cached.hostInputMutationTracker!;
  let hostOverlaps = 0;
  host.overlaps = (input, changed) => {
    ++hostOverlaps;
    return input === changed;
  };
  host.changes = new Set([path.join(root, "node_modules", "other.d.ts")]);
  const narrow = async () => {
    const frontier = await settleProjectMutationEvents(cached);
    return matchesNarrowPersistentInputs(cached, main, {
      ...TtscGenerationProof.create(cached, main, undefined, true),
      frontier,
    });
  };
  assert.equal(await narrow(), true);
  hostOverlaps = 0;
  assert.equal(await narrow(), true);
  assert.equal(hostOverlaps, 0, "the narrow proof compares a heard event once");
  host.changes = new Set();
  delete host.overlaps;
  project.changes = new Set();
  project.unproven = undefined;
  delete project.overlaps;

  // 2. Without content authority, one round shares one walk.
  project.contentAuthoritative = false;
  const [first, joined] = await Promise.all([
    settleProjectMutationEvents(cached),
    settleProjectMutationEvents(cached),
  ]);
  assert.equal(first, joined, "both deliveries joined one round");
  assert.equal(deliver(main, first), true);
  assert.equal(deliver(second, joined), true);
  assert.equal(walks, 1, "the round's members share one walk");

  // 3. An edit is still seen, by the watcher or by the walk.
  project.contentAuthoritative = true;
  fs.writeFileSync(second, "export const second = 3;\n");
  project.changes.add(second);
  assert.equal(
    deliver(main, await settleProjectMutationEvents(cached)),
    false,
    "an edit the watcher reports",
  );
  // The tracker's own identity ties an event outside the walk to the input.
  project.changes = new Set([readme]);
  project.overlaps = (input, changed) => input === second && changed === readme;
  assert.equal(
    deliver(main, await settleProjectMutationEvents(cached)),
    false,
    "an edit tied to an event outside the walk",
  );
  delete project.overlaps;
  project.changes = new Set();
  project.contentAuthoritative = false;
  assert.equal(
    deliver(main, await settleProjectMutationEvents(cached)),
    false,
    "an edit only the walk finds",
  );
  project.contentAuthoritative = true;
  project.covered = new Set([main]);
  assert.equal(
    deliver(main, await settleProjectMutationEvents(cached)),
    false,
    "an edit of an input no watcher covers",
  );
  project.covered = new Set([main, second]);
  project.unproven = new Set([path.join(root, "src")]);
  assert.equal(
    deliver(main, await settleProjectMutationEvents(cached)),
    false,
    "an edit below a watch not proven to deliver",
  );
}

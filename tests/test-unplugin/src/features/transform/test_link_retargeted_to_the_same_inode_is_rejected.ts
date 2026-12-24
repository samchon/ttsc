import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

import { TRANSFORM_RESULT_FILESYSTEM } from "../../../../../packages/unplugin/src/core/transform/cache/TRANSFORM_RESULT_FILESYSTEM";
import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { resetTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/resetTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import { TRANSFORM_CLOCK_REFERENCE_DIRECTORIES } from "../../../../../packages/unplugin/src/core/transform/clock/TRANSFORM_CLOCK_REFERENCE_DIRECTORIES";
import type { TtscDeliveryFrontier } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscDeliveryFrontier";
import type { TtscProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscProjectMutationTracker";
import { settleProjectMutationEvents } from "../../../../../packages/unplugin/src/core/transform/tracker/settleProjectMutationEvents";
import { TtscGenerationProof } from "../../../../../packages/unplugin/src/core/transform/validation/TtscGenerationProof";
import { matchesCachedSource } from "../../../../../packages/unplugin/src/core/transform/validation/matchesCachedSource";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";
import { createCachedDeliveryUnitFixture } from "../../internal/transform-project-cache/createCachedDeliveryUnitFixture";
import { observeValidationUnitGeneration } from "../../internal/transform-project-cache/observeValidationUnitGeneration";

/**
 * Verifies a dependency link moved to another directory whose files are the
 * same inodes rejects a cached delivery, whatever the trackers can prove
 * (samchon/ttsc#1964, samchon/ttsc#1971).
 *
 * Pnpm hard-links the identical files of two dependency sets to one inode, so
 * moving the link between them changes no stamp of the file. Its imports then
 * resolve to other packages. The complete snapshot compared every real path,
 * and the narrow proofs that replaced it for a gap or a failed tracker compared
 * metadata alone.
 *
 * 1. Record a declaration behind a link as a graph input, as an observed input and
 *    as a universal input, and earn its metadata witness.
 * 2. Retarget the link while the trackers are healthy, gapped, lost, failed and
 *    withdrawn, and expect each delivery to reject and the restored link to be
 *    served.
 * 3. Count the resolutions of one quiet round: one for the linked directory, none
 *    for a directory without a link.
 * 4. Move a link within a round, and expect what one member read to stand for no
 *    other: replace a linkless directory by a link after one member's drain,
 *    and the joined member that hears it rejects; retarget the link and lose
 *    the host proof after one member read its directory, and the other rejects
 *    and does not restore the proof; move the link between the round's reading
 *    of its directory and a replay, and a later move back is rejected.
 *
 * @evidence contracts/testing.md#behavioral-verification The production settling and validator decide each delivery over real directory links and hard links, through the cache filesystem seam.
 * @evidence contracts/testing.md#independent-expectations The link's target is an input the compile recorded, so a moved one has to reject whatever the stamps say; the authored layout fixes which directories carry a link.
 * @evidence contracts/testing.md#distinguishing-cases Three recorded forms cross five tracker states, the restored link contrasts with the moved one, a linkless directory contrasts with the linked one in cost and in sharing, and a gap and a replay each follow an earlier reading of the round.
 * @evidence contracts/testing.md#execution-ownership Unit test: literal tracker records run in process; no watcher, compiler or host starts.
 */
export async function test_link_retargeted_to_the_same_inode_is_rejected(): Promise<void> {
  // Each scene owns its files and trackers, so their clock waits overlap.
  const retargets = await Promise.allSettled(
    (["graph", "observed", "universal"] as const).flatMap((form) =>
      (["healthy", "gap", "lost", "failed", "withdrawn"] as const).map(
        (state) => assertRetargetRejects(form, state),
      ),
    ),
  );
  const failures = retargets.flatMap((scene) =>
    scene.status === "rejected" ? [scene.reason as unknown] : [],
  );
  if (failures.length !== 0)
    throw new AggregateError(failures, "Retargeted link scenes failed");

  // 3. A quiet round resolves the linked directory once and no other.
  const quiet = createScene("graph");
  try {
    for (let count = 0; count < 2; ++count)
      assert.equal(await quiet.deliver(), true);
    const round = await Promise.all([
      settleProjectMutationEvents(quiet.cached),
      settleProjectMutationEvents(quiet.cached),
    ]);
    quiet.resolved.length = 0;
    for (const frontier of round) assert.equal(quiet.validate(frontier), true);
    const count = (directory: string) =>
      quiet.resolved.filter((file) => file === directory).length;
    assert.equal(count(path.dirname(quiet.declaration)), 1, "the link");
    assert.equal(count(path.dirname(quiet.plain)), 0, "no link");
    assert.deepEqual(
      quiet.resolved.filter((file) => file.endsWith("index.d.ts")),
      [],
      "no input is resolved itself",
    );
  } finally {
    quiet.dispose();
  }

  // 4. A location one member was excused from reading is not shared.
  const heard = createScene("graph");
  try {
    for (let count = 0; count < 2; ++count)
      assert.equal(await heard.deliver(), true);
    const pending: (() => void)[] = [];
    heard.project.drain = () =>
      new Promise((resolve) => pending.push(() => resolve(true)));
    let drains = 0;
    let report: (() => void) | undefined;
    const directory = path.dirname(heard.plain);
    heard.host.drain = () =>
      ++drains === 1
        ? Promise.resolve(true)
        : new Promise((resolve) => {
            report = () => {
              heard.host.changes.add(directory);
              resolve(true);
            };
          });
    const first = settleProjectMutationEvents(heard.cached);
    await new Promise((resolve) => setImmediate(resolve));
    fs.renameSync(directory, `${directory}-moved`);
    linkDirectory(`${directory}-moved`, directory);
    const joined = settleProjectMutationEvents(heard.cached);
    assert.ok(report, "the joined member drains the host again");
    for (const release of pending) release();
    assert.equal(heard.validate(await first), true, "the silent member");
    report();
    assert.equal(heard.validate(await joined), false, "the hearing member");
  } finally {
    heard.dispose();
  }

  // A directory read before a gap does not close it.
  const lost = createScene("observed");
  try {
    for (let count = 0; count < 2; ++count)
      assert.equal(await lost.deliver(), true);
    const round = await Promise.all([
      settleProjectMutationEvents(lost.cached),
      settleProjectMutationEvents(lost.cached),
    ]);
    assert.equal(lost.validate(round[0]), true);
    lost.retarget("b");
    lost.host.unverified = true;
    assert.equal(lost.validate(round[1]), false, "the gap is read again");
    assert.equal(lost.host.unverified, true, "its authority stays lost");
  } finally {
    lost.dispose();
  }

  // A round's directory is not paired with a later resolution.
  const paired = createScene("graph");
  try {
    for (let count = 0; count < 2; ++count)
      assert.equal(await paired.deliver(), true);
    const frontier = await settleProjectMutationEvents(paired.cached);
    paired.retarget("b");
    frontier.locations.directory(paired.declaration);
    paired.retarget("a");
    assert.equal(paired.validate(frontier), true, "the recorded link");
    paired.retarget("b");
    assert.equal(await paired.deliver(), false, "the moved link");
  } finally {
    paired.dispose();
  }
}

/** Move and restore the link of one recorded form under one tracker state. */
async function assertRetargetRejects(
  form: "graph" | "observed" | "universal",
  state: "healthy" | "gap" | "lost" | "failed" | "withdrawn",
): Promise<void> {
  const scene = createScene(form);
  try {
    const label = `${form}, ${state}`;
    assert.equal(await scene.deliver(), true, `${label}: first`);
    assert.equal(await scene.deliver(), true, `${label}: witnessed`);
    const { cached, host, project } = scene;
    const enter = () => {
      if (state === "gap") project.unverified = true;
      if (state === "lost") host.unverified = true;
      if (state === "failed") project.failed = host.failed = true;
      if (state === "withdrawn") {
        cached.projectMutationTracker = undefined;
        cached.hostInputMutationTracker = undefined;
      }
    };
    enter();
    assert.equal(await scene.deliver(), true, `${label}: unmoved`);
    scene.retarget("b");
    enter();
    assert.equal(await scene.deliver(), false, `${label}: moved`);
    scene.retarget("a");
    enter();
    assert.equal(await scene.deliver(), true, `${label}: restored`);
  } finally {
    scene.dispose();
  }
}

/** A generation over a pnpm layout with two dependency sets of one package. */
function createScene(form: "graph" | "observed" | "universal") {
  const fixture = createCachedDeliveryUnitFixture();
  const root = path.dirname(path.dirname(fixture.file));
  const store = path.join(root, "store", "index.d.ts");
  const plain = path.join(root, "node_modules", "plain", "index.d.ts");
  const link = path.join(root, "node_modules", "dep");
  const declaration = path.join(link, "index.d.ts");
  const target = (set: "a" | "b") =>
    path.join(
      root,
      "node_modules",
      ".pnpm",
      `dep@1.0.0_${set}`,
      "node_modules",
      "dep",
    );
  const retarget = (set: "a" | "b") => {
    if (fs.existsSync(link)) fs.unlinkSync(link);
    linkDirectory(target(set), link);
  };
  for (const file of [store, plain]) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, "export declare const value: 1;\n");
  }
  for (const set of ["a", "b"] as const) {
    fs.mkdirSync(target(set), { recursive: true });
    fs.linkSync(store, path.join(target(set), "index.d.ts"));
  }
  retarget("a");
  for (const file of [fixture.file, store, plain])
    fs.utimesSync(file, new Date(0), new Date(0));
  const resolved: string[] = [];
  const cache = createTtscTransformCache({
    realpath(file) {
      resolved.push(file);
      return fs.realpathSync.native(file);
    },
  });
  const result = {
    ...fixture.good.result,
    ...(form === "universal"
      ? {
          hostInputs: [declaration],
          hostInputHashes: {
            [declaration]: createHash("sha256")
              .update(fs.readFileSync(declaration))
              .digest("hex"),
          },
          hostInputRealpaths: {
            [declaration]: fs.realpathSync.native(declaration),
          },
        }
      : {}),
    graph: {
      edges: {
        "src/main.ts": form === "universal" ? [plain] : [declaration, plain],
      },
      configs: [],
      globals: [],
    },
  };
  TRANSFORM_RESULT_FILESYSTEM.set(result, transformFilesystem(cache));
  const cached = observeValidationUnitGeneration(root, result);
  if (form === "observed")
    cached.externalInputObservations = {
      [declaration]: {
        fileExists: true,
        realpath: { ok: true, path: fs.realpathSync.native(declaration) },
      },
    };
  TRANSFORM_CLOCK_REFERENCE_DIRECTORIES.set(
    cached,
    TestProject.tmpdir("ttsc-retarget-clock-"),
  );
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
  const project = tracker([fixture.file]);
  const host = tracker([]);
  cached.projectMutationTracker = project;
  cached.hostInputMutationTracker = host;
  const validate = (frontier: TtscDeliveryFrontier) =>
    matchesCachedSource(cached, fixture.file, fixture.source, undefined, {
      ...TtscGenerationProof.create(cached, fixture.file, undefined, true),
      frontier,
    });
  return {
    cached,
    declaration,
    deliver: async () => {
      // A stamp inside the reference's own tick cannot stand for content yet.
      nextFilesystemTick();
      return validate(await settleProjectMutationEvents(cached));
    },
    dispose: () => {
      resetTtscTransformCache(cache);
      fixture.dispose();
    },
    host,
    plain,
    project,
    resolved,
    retarget,
    validate,
  };
}

function linkDirectory(target: string, link: string): void {
  fs.symlinkSync(
    target,
    link,
    process.platform === "win32" ? "junction" : "dir",
  );
}

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createInputObserver } from "../../../../../packages/unplugin/src/core/observer/createInputObserver";
import { filesystemListingDevices } from "../../../../../packages/unplugin/src/core/transform/clock/filesystemListingDevices";
import { isClockProbePath } from "../../../../../packages/unplugin/src/core/transform/clock/isClockProbePath";
import { projectClockDirectory } from "../../../../../packages/unplugin/src/core/transform/clock/projectClockDirectory";
import { refreshFilesystemClockReference } from "../../../../../packages/unplugin/src/core/transform/clock/refreshFilesystemClockReference";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../../../../../packages/unplugin/src/core/transform/filesystem/TtscTransformFilesystemOperations";
import { inputMetadataEvidence } from "../../../../../packages/unplugin/src/core/transform/inputs/inputMetadataEvidence";
import type { TtscProjectMutationTracker } from "../../../../../packages/unplugin/src/core/transform/tracker/TtscProjectMutationTracker";
import { brokeredTrackerSink } from "../../../../../packages/unplugin/src/core/transform/tracker/broker/brokeredTrackerSink";
import { ProcessOwner } from "../../../../../packages/unplugin/src/core/transform/utils/ProcessOwner";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";
import { observerWaves } from "../../internal/observerWaves";

/**
 * Verifies a project on another device than the temporary directory gets a
 * clock reference of its own, and nothing hears the probe that mints it
 * (samchon/ttsc#1972).
 *
 * A metadata signature stands for content only against a reference of its own
 * device. References were minted in the temporary directory alone, so a project
 * on a second drive, a container mount or a disk beside a tmpfs reread the
 * content of every uncovered input on every delivery.
 *
 * 1. Observe the project through a view that reports it on its own device, mint,
 *    and expect an old input to be separable. Mint again in a later tick, and
 *    expect the directory stamps of both devices to be admitted.
 * 2. Report the project on the temporary directory's device, and expect no probe
 *    in the installation. Withhold the installation, and expect no reference of
 *    the project's device.
 * 3. Ask for many projects' directories, and repeatedly for one that cannot be
 *    created, and expect at most one exit listener.
 * 4. Deliver the probe's events to a tracker sink and an input observer, and
 *    expect neither to act on them.
 *
 * @evidence contracts/testing.md#behavioral-verification The production reference writer mints real probes in a real installation, observed through a view that only renumbers devices; the production sink and observer receive the probe's events.
 * @evidence contracts/testing.md#independent-expectations The renumbered devices fix which files a reference can cover, and the absence of the installation fixes that none can, without consulting the writer. The native device number and its successor name the two devices whose directories a probe moved.
 * @evidence contracts/testing.md#distinguishing-cases Another device, the same device, no installation, many projects, a directory that cannot be created and foreign names beside the probe are separate rows.
 * @evidence contracts/testing.md#execution-ownership Unit test: the writer, the sink and the observer run in process over a temporary project; no watcher, compiler or host runs.
 */
export async function test_clock_reference_covers_a_project_on_another_device(): Promise<void> {
  const root = fs.realpathSync.native(TestProject.tmpdir("ttsc-clock-device-"));
  const modules = path.join(root, "node_modules");
  const input = path.join(modules, "dep", "index.d.ts");
  fs.mkdirSync(path.dirname(input), { recursive: true });
  fs.writeFileSync(input, "export {};\n");
  fs.utimesSync(input, new Date(0), new Date(0));
  nextFilesystemTick();
  fs.writeFileSync(
    path.join(root, "tsconfig.json"),
    JSON.stringify({ include: ["src"] }),
  );
  const temporary = TestProject.tmpdir("ttsc-clock-temporary-");
  const clocks = path.join(modules, ".cache", "ttsc", "temp");
  const owned = `ttsc-clock-${ProcessOwner.name()}`;
  const directory = path.join(clocks, owned);

  let rootReads = 0;

  /** The native view, with the project renumbered to another device. */
  const view = (elsewhere: boolean): TtscTransformFilesystemOperations => {
    const renumber = (file: string, stats: fs.BigIntStats) =>
      elsewhere && path.resolve(file).startsWith(root)
        ? Object.defineProperty(stats, "dev", { value: stats.dev + 1n })
        : stats;
    return {
      ...DEFAULT_FILESYSTEM_OPERATIONS,
      lstat: (file) => renumber(file, fs.lstatSync(file, { bigint: true })),
      statBigInt: (file) => {
        if (file === root) ++rootReads;
        return renumber(file, fs.statSync(file, { bigint: true }));
      },
    };
  };

  // 1. The project's own device is covered by a probe in its installation.
  const elsewhere = view(true);
  refreshFilesystemClockReference(temporary, elsewhere);
  assert.equal(
    inputMetadataEvidence(input, elsewhere)?.separable,
    false,
    "the temporary directory's reference says nothing here",
  );
  refreshFilesystemClockReference(temporary, elsewhere, root);
  assert.equal(inputMetadataEvidence(input, elsewhere)?.separable, true);
  // A later tick lets each probe directory show that an entry change moves it.
  nextFilesystemTick();
  refreshFilesystemClockReference(temporary, elsewhere, root);
  assert.equal(inputMetadataEvidence(input, elsewhere)?.separable, true);
  assert.equal(fs.readdirSync(directory).length, 1, "one probe is kept");
  assert.equal(rootReads, 1, "a delivery's own root check is not repeated");
  const native = fs.statSync(temporary, { bigint: true }).dev;
  assert.deepEqual(
    filesystemListingDevices(elsewhere),
    new Set([native, native + 1n]),
    "both probes admit their own device's directory stamps",
  );

  // 2. A project on the temporary directory's device writes nothing there.
  fs.rmSync(path.join(modules, ".cache"), { recursive: true });
  const together = view(false);
  refreshFilesystemClockReference(temporary, together, root);
  assert.equal(inputMetadataEvidence(input, together)?.separable, true);
  assert.equal(fs.existsSync(clocks), false);

  // An installation that cannot hold the probe leaves content comparison.
  fs.writeFileSync(path.join(modules, ".cache"), "");
  refreshFilesystemClockReference(temporary, elsewhere, root);
  assert.equal(inputMetadataEvidence(input, elsewhere)?.separable, false);
  fs.rmSync(path.join(modules, ".cache"));

  // 3. Neither more projects nor repeated failures register more listeners.
  const listeners = process.listenerCount("exit");
  for (let index = 0; index < 12; ++index) {
    const project = fs.realpathSync.native(
      TestProject.tmpdir("ttsc-clock-projects-"),
    );
    fs.mkdirSync(path.join(project, "node_modules"));
    assert.ok(projectClockDirectory(project));
  }
  const blocked = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-clock-blocked-"),
  );
  const occupied = path.join(blocked, "node_modules", ".cache", "ttsc", "temp");
  fs.mkdirSync(occupied, { recursive: true });
  fs.writeFileSync(path.join(occupied, owned), "");
  for (let count = 0; count < 12; ++count)
    assert.equal(projectClockDirectory(blocked), undefined);
  assert.ok(process.listenerCount("exit") <= listeners + 1);

  // 4. Neither a tracker nor an observer acts on the probe.
  const probe = path.join(directory, "clock-reference-0");
  const earlier = path.join(clocks, "ttsc-clock-41", "clock-reference-0");
  for (const file of [directory, probe, earlier])
    assert.ok(isClockProbePath(file), file);
  for (const file of [
    clocks,
    path.join(clocks, "ttsc-unplugin-a", "clock-reference"),
    path.join(directory, "other.ts"),
    path.join(root, "ttsc-clock-1", "clock-reference-0"),
  ])
    assert.equal(isClockProbePath(file), false, file);
  let classified = 0;
  const tracker: TtscProjectMutationTracker = {
    changes: new Set(),
    changesOmitted: false,
    close: () => undefined,
    failed: false,
    membershipChanged: false,
  };
  for (const filters of [
    { classify: () => void ++classified as undefined },
    { membership: () => ++classified > 0, content: () => ++classified > 0 },
  ])
    for (const eventType of ["rename", "change"])
      brokeredTrackerSink(tracker, filters).event(
        root,
        path.relative(root, probe),
        eventType,
      );
  assert.equal(classified, 0);
  assert.deepEqual(
    { changes: tracker.changes.size, moved: tracker.membershipChanged },
    { changes: 0, moved: false },
  );

  let reads = 0;
  let notify: ((eventType: string, file: string | null) => void) | undefined;
  const observer = createInputObserver(() => undefined, {
    filesystem: {
      ...DEFAULT_FILESYSTEM_OPERATIONS,
      lstat: (file) => {
        if (file === input) ++reads;
        return fs.lstatSync(file, { bigint: true });
      },
    },
    poll: () => ({ close: () => undefined }),
    watch: (watched, listener) => {
      if (path.resolve(watched) === root) notify = listener;
      return { close: () => undefined };
    },
  });
  try {
    observer.open(root, false);
    // An input inside ttsc's own cache has the cache heard, probe included.
    observer.replace(path.join(root, "owner"), [
      { file: input },
      { file: path.join(modules, ".cache", "ttsc", "held.json") },
    ]);
    assert.ok(notify);
    await observerWaves();
    reads = 0;
    notify("change", path.relative(root, probe));
    await observerWaves();
    assert.equal(reads, 0, "the probe's event rechecks nothing");
    notify("change", path.join("node_modules", "unrelated.txt"));
    await observerWaves();
    assert.ok(reads > 0, "another event does");
  } finally {
    await observer.dispose();
  }
}

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createInputObserver } from "../../../../../packages/unplugin/src/core/observer/createInputObserver";
import { openWatchPoller } from "../../../../../packages/unplugin/src/core/observer/openWatchPoller";
import { wallClockMovedBack } from "../../../../../packages/unplugin/src/core/observer/wallClockMovedBack";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import type { TtscTransformFilesystemOperations } from "../../../../../packages/unplugin/src/core/transform/filesystem/TtscTransformFilesystemOperations";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { nextFilesystemTick } from "../../../../utils/src/internal/nextFilesystemTick";
import { observerWaves } from "../../internal/observerWaves";
import { createTickPinnedFilesystem } from "../../internal/transform-project-cache/createTickPinnedFilesystem";

/**
 * Verifies the input observer proves an unchanged polled input by its metadata
 * signature and reads its content only when that signature moves or cannot
 * stand for the bytes (samchon/ttsc#1965).
 *
 * A hard-linked file, as pnpm installs every dependency file, is polled because
 * a write through its other link notifies no watcher of this path. Each poll
 * tick used to read the whole file twice, so an idle dev server kept rereading
 * unchanged declarations.
 *
 * 1. Register a hard-linked input and tick the poll until its signature is
 *    recorded, counting content reads. Tick again and expect no read, no probe
 *    write and no report, then a probe write once the clock was rolled back.
 * 2. Write through the other link and expect one reload of the owner. Retarget a
 *    link to another path of the same inode and expect its event to report the
 *    owner.
 * 3. Pin every stamp into one clock tick and expect a read on every tick.
 * 4. Advance two supplied clocks together and apart, and start and close the
 *    shared poll on supplied timers.
 *
 * @evidence contracts/testing.md#behavioral-verification The production observer polls a real hard-linked file through its injected poll and filesystem view, and reports owners through its callback.
 * @evidence contracts/testing.md#independent-expectations Zero reads and probe writes for an unchanged separable signature, a probe write after a rollback, a reload after a real write through the other link, a reload after a real retarget that moves no stamp, and reads on every tick when no stamp is separable follow from the issue's required behavior, not from observer output.
 * @evidence contracts/testing.md#distinguishing-cases An unchanged input, a write through the other link, a link retargeted to the same inode and a filesystem whose stamps never leave one tick are separate rows.
 * @evidence contracts/testing.md#execution-ownership Unit test: the observer runs in process with stub watch and poll seams over a temporary project; no native watcher or host runs, and the observer is disposed in finally.
 */
export async function test_input_observer_proves_unchanged_inputs_by_metadata(): Promise<void> {
  const root = fs.realpathSync.native(
    TestProject.tmpdir("ttsc-input-observer-metadata-"),
  );
  TestProject.writeFiles(root, {
    "src/main.ts": "export const value = 1;\n",
    "tsconfig.json": JSON.stringify({ include: ["src"] }),
    "store/index.d.ts": "export declare const value: 1;\n",
  });
  const store = path.join(root, "store", "index.d.ts");
  const input = path.join(root, "node_modules", "dep", "index.d.ts");
  fs.mkdirSync(path.dirname(input), { recursive: true });
  fs.linkSync(store, input);
  fs.utimesSync(input, new Date(0), new Date(0));
  nextFilesystemTick();
  const owner = path.join(root, "owners", "main");

  const observe = (
    filesystem: TtscTransformFilesystemOperations,
    target = input,
  ) => {
    const reloads: string[] = [];
    let tick: (() => void) | undefined;
    let notify: ((eventType: string, file: string | null) => void) | undefined;
    const observer = createInputObserver(
      ({ reload }) => reloads.push(...reload),
      {
        // An answer is consumed, as the default's is.
        clockMoved: () => {
          const moved = rolledBack;
          rolledBack = false;
          return moved;
        },
        filesystem,
        poll: (listener) => {
          tick = listener;
          return { close: () => undefined };
        },
        watch: (directory, listener) => {
          if (path.resolve(directory) === root) notify = listener;
          return { close: () => undefined };
        },
      },
    );
    observer.open(root, false);
    observer.replace(owner, [{ file: target }]);
    assert.ok(tick, "a hard-linked input is polled");
    assert.ok(notify, "the project root is watched");
    return { notify, observer, reloads, tick };
  };

  let reads = 0;
  const retargetable = path.join(root, "node_modules", "linked", "index.d.ts");
  let mints = 0;
  let rolledBack = false;
  const counted: TtscTransformFilesystemOperations = {
    ...DEFAULT_FILESYSTEM_OPERATIONS,
    lstat(file) {
      if (path.basename(file).startsWith("clock-reference")) ++mints;
      return DEFAULT_FILESYSTEM_OPERATIONS.lstat(file);
    },
    readFile(file) {
      if ([input, retargetable].includes(path.resolve(file))) ++reads;
      return DEFAULT_FILESYSTEM_OPERATIONS.readFile(file);
    },
  };
  const separable = observe(counted);
  try {
    // 1. The first tick reads and records the signature.
    separable.tick();
    assert.ok(reads > 0, "the first tick captures content");

    // Later ticks read nothing while the signature holds.
    reads = mints = 0;
    for (let index = 0; index < 3; index++) separable.tick();
    assert.equal(reads, 0, "an unchanged input costs metadata alone");
    assert.equal(mints, 0, "an idle observer writes no probe");
    rolledBack = true;
    separable.tick();
    assert.ok(mints > 0, "a clock rolled back is minted again");
    mints = 0;
    rolledBack = true;
    separable.notify("change", path.join("src", "main.ts"));
    await observerWaves();
    assert.ok(mints > 0, "whichever check asks first");
    assert.deepEqual(separable.reloads, []);

    // 2. A write through the other link moves the signature.
    fs.writeFileSync(store, "export declare const value: 2;\n");
    separable.tick();
    assert.ok(reads > 0, "a moved signature captures content");
    assert.deepEqual(separable.reloads, [owner]);
  } finally {
    await separable.observer.dispose();
  }

  // A link retargeted to the same inode keeps every stamp but moves the
  // real path, which its event reports without waiting for the poll.
  const linked = path.dirname(retargetable);
  const versions = ["a", "b"].map((name) =>
    path.join(root, "node_modules", ".pnpm", name),
  );
  for (const version of versions) {
    fs.mkdirSync(version, { recursive: true });
    fs.linkSync(store, path.join(version, "index.d.ts"));
  }
  fs.utimesSync(store, new Date(0), new Date(0));
  nextFilesystemTick();
  const link = (version: string) =>
    fs.symlinkSync(
      version,
      linked,
      process.platform === "win32" ? "junction" : "dir",
    );
  link(versions[0]!);
  const retargeted = observe(counted, retargetable);
  try {
    retargeted.tick();
    reads = 0;
    retargeted.tick();
    assert.equal(reads, 0, "the linked input earned its signature");
    fs.unlinkSync(linked);
    link(versions[1]!);
    retargeted.notify("rename", path.join("node_modules", "linked"));
    await observerWaves();
    assert.deepEqual(retargeted.reloads, [owner]);
  } finally {
    await retargeted.observer.dispose();
  }

  // 3. Stamps that never leave one tick cannot stand for the bytes.
  const recorded: string[] = [];
  const pinned = createTickPinnedFilesystem({
    device: fs.statSync(input, { bigint: true }).dev,
    reads: recorded,
    watch: "silent",
  });
  const inseparable = observe({
    ...DEFAULT_FILESYSTEM_OPERATIONS,
    ...(pinned.operations as Partial<TtscTransformFilesystemOperations>),
    watch: undefined,
  });
  try {
    const tickLedger = new TestFailureLedger();
    for (let index = 0; index < 3; index++) {
      tickLedger.row(`inseparable tick ${index}`, () => {
        recorded.length = 0;
        inseparable.tick();
        assert.ok(
          recorded.includes(input),
          `tick ${index}: an inseparable stamp is read`,
        );
      });
    }
    tickLedger.throwIfFailed("inseparable stamp tick rows failed");
  } finally {
    await inseparable.observer.dispose();
  }

  // 4. The defaults of both seams, on supplied clocks and timers.
  const now = { monotonic: 10, wall: 1_000_000 };
  const moved = wallClockMovedBack(() => ({ ...now }));
  const clockLedger = new TestFailureLedger();
  for (const [index, [monotonic, wall, expected]] of (
    [
      [0, 0, true],
      [0, 0, false],
      [500, 500, false],
      [500, 60_000, false],
      [500.5, 499, false],
      [500, 498, true],
      [500, 500, false],
      [0, -2, true],
      [3_600_000, 0, true],
    ] as const
  ).entries()) {
    now.monotonic += monotonic;
    now.wall += wall;
    const label = `step ${index}: ${monotonic} ms passed, ${wall} shown`;
    clockLedger.row(label, () => {
      assert.equal(moved(), expected, label);
    });
  }
  clockLedger.throwIfFailed("wallClockMovedBack rows failed");
  assert.equal(wallClockMovedBack()(), true, "nothing vouches for the past");

  const steps: string[] = [];
  let listened: (() => void) | undefined;
  const timer = { unref: () => steps.push("unref") } as unknown;
  const poll = openWatchPoller(() => steps.push("tick"), {
    clearInterval: (cleared) => {
      assert.equal(cleared, timer);
      steps.push("clear");
    },
    setInterval: (listener, milliseconds) => {
      listened = listener;
      steps.push(`every ${milliseconds}`);
      return timer as NodeJS.Timeout;
    },
  });
  listened!();
  poll.close();
  assert.deepEqual(steps, ["every 500", "unref", "tick", "clear"]);
}

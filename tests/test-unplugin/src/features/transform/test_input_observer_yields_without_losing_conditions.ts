import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createInputObserver } from "../../../../../packages/unplugin/src/core/observer/createInputObserver";
import { TestProject } from "../../../../utils/src/TestProject";
import { waitFor } from "../../internal/adapter-vite-serve/waitFor";
import { observerWaves } from "../../internal/observerWaves";

/**
 * Verifies large native waves yield to host turns without dropping conditions.
 *
 * A wave that checked every input in one turn would block the host, and one
 * that yields can lose what changes in between.
 *
 * 1. Change the last input under an alias-named event, and during the yield change
 *    an input the wave already visited.
 * 2. Require a host turn before the first report, and one report per wave.
 * 3. Dispose another observer during its yield, call its retired poll callback,
 *    and require no report.
 *
 * @evidence contracts/testing.md#behavioral-verification Actual observer registrations and real changed bytes produce one callback per wave. A timer must run before the final condition reports, and an event during that timer must independently report its earlier condition; disposal cancels the unfinished wave.
 * @evidence contracts/testing.md#independent-expectations Authored first/last files and separate owner names define literal reload lists. A native timer's progress is observed independently of the observer, and no assertion depends on its chunk quota or elapsed speed.
 * @evidence contracts/testing.md#distinguishing-cases The large unchanged prefix contrasts with the changed final condition, then a newly changed already-visited input distinguishes preserving next-wave events from clearing them. Disposal before the last chunk and a stale poll callback contrast with the live observer's eventual reports.
 * @evidence contracts/testing.md#execution-ownership This source unit invokes createInputObserver over temporary native files through supported watch/poll capabilities. It creates no real native watcher, host, compiler or producer; finally awaits both disposals and joins its timer work.
 */
export async function test_input_observer_yields_without_losing_conditions(): Promise<void> {
  // More inputs than one turn checks, so the wave yields before the last one.
  const names = Array.from({ length: 80 }, (_, i) => `input-${i}.ts`);
  const root = TestProject.createProject(
    Object.fromEntries(names.map((name) => [name, "before"])),
  );
  const files = names.map((name) => path.join(root, name));
  const reports: string[][] = [];
  let emit!: (event: string, file: string | null) => void;
  let yielded = false;
  const firstOwner = path.join(root, "first-owner");
  const lastOwner = path.join(root, "last-owner");
  const aliasOwner = path.join(root, "alias-owner");
  fs.mkdirSync(path.join(root, "left"));
  fs.mkdirSync(path.join(root, "right"));
  fs.writeFileSync(path.join(root, "left/input.ts"), "same");
  fs.writeFileSync(path.join(root, "right/input.ts"), "same");
  const link = path.join(root, "linked");
  const linkKind = process.platform === "win32" ? "junction" : "dir";
  fs.symlinkSync(path.join(root, "left"), link, linkKind);
  const observer = createInputObserver(
    ({ reload }) => {
      assert.equal(
        yielded,
        true,
        "a host turn precedes the late condition's report",
      );
      reports.push([...reload]);
    },
    {
      caseSensitive: () => true,
      poll: () => ({ close: () => undefined }),
      watch: (_root, listener) => {
        emit = listener;
        return { close: () => undefined };
      },
    },
  );
  try {
    observer.open(root, false);
    observer.replace(
      firstOwner,
      [{ file: files[0]! }],
      false,
      observer.begin(),
    );
    observer.replace(
      lastOwner,
      files.slice(1).map((file) => ({ file })),
      false,
      observer.begin(),
    );
    observer.replace(
      aliasOwner,
      [{ file: path.join(link, "input.ts") }],
      false,
      observer.begin(),
    );
    fs.writeFileSync(files.at(-1)!, "after");
    emit("change", path.join(root, "NATIVE~1.TS"));
    const turn = new Promise<void>((resolve) =>
      setTimeout(() => {
        yielded = true;
        fs.unlinkSync(link);
        fs.symlinkSync(path.join(root, "right"), link, linkKind);
        fs.writeFileSync(files[0]!, "after");
        emit("change", path.join(root, "OTHER~1.TS"));
        resolve();
      }, 0),
    );
    await waitFor(() => reports.length === 2, "both waves report");
    await turn;
    assert.deepEqual(reports, [[lastOwner, aliasOwner], [firstOwner]]);
  } finally {
    await observer.dispose();
  }

  let disposedReports = 0;
  let retiredPoll: (() => void) | undefined;
  const disposed = createInputObserver(
    () => {
      ++disposedReports;
    },
    {
      caseSensitive: () => true,
      poll: (listener) => {
        retiredPoll = listener;
        return { close: () => undefined };
      },
      watch: (_root, listener) => {
        emit = listener;
        return { close: () => undefined };
      },
    },
  );
  try {
    disposed.open(root, false);
    disposed.replace(
      lastOwner,
      files.map((file) => ({ file })),
      false,
      disposed.begin(),
    );
    fs.writeFileSync(files.at(-1)!, "disposed-change");
    emit("change", path.join(root, "DISPOSE~1.TS"));
    await new Promise<void>((resolve) =>
      setTimeout(() => {
        disposed.open(root, true);
        void disposed.dispose().then(resolve);
      }, 0),
    );
    assert.ok(retiredPoll);
    retiredPoll();
    await observerWaves();
    assert.equal(
      disposedReports,
      0,
      "dispose cancels remaining chunks and stale poll callbacks",
    );
  } finally {
    await disposed.dispose();
  }
}

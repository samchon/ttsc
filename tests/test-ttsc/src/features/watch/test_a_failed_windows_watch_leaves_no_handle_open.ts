import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { DirectoryWatcher } from "../../../../../packages/ttsc/src/launcher/internal/watch/DirectoryWatcher";
import type { FilesystemWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/FilesystemWatch";
import { endWatchWithDirectory } from "../../../../../packages/ttsc/src/launcher/internal/watch/endWatchWithDirectory";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";
import { authorWatchHandles } from "../../internal/authorWatchHandles";

/**
 * Verifies a Windows watch that fails is told to its owner and leaves no handle
 * open, neither its own nor the one of its parent directory.
 *
 * Two watches in one directory share the watch of that directory. A failure can
 * come from either, before the owner could subscribe (samchon/ttsc#3333) and
 * together with a handle that refuses to close (samchon/ttsc#3141).
 *
 * 1. Fail the shared parent, which also refuses to close: both owners are told,
 *    and both of their handles close once.
 * 2. Fail the watch or its parent while it opens, by a report or a throw: the open
 *    throws that error and closes what it had opened. A second try succeeds,
 *    and a late error of the first one reaches nobody.
 * 3. Remove the directory or its parent while it opens: the open throws ENOENT.
 * 4. Fail one watch while its sibling is open: the sibling and the shared parent
 *    stay open.
 *
 * @evidence contracts/testing.md#behavioral-verification The real adapter opens, fails and closes handles that the unit supplied over real directories.
 * @evidence contracts/testing.md#independent-expectations Which handles are open at each failure follows from the order of opening, the parent first, and every error is an authored object.
 * @evidence contracts/testing.md#distinguishing-cases A failing parent and a failing child, a report and a throw, and a parent with one and with two watches leave different handles to close.
 * @evidence contracts/testing.md#execution-ownership Each row owns its directories and handles. No native watch opens, so it runs on every platform.
 */
export function test_a_failed_windows_watch_leaves_no_handle_open(): void {
  const ledger = new TestFailureLedger();
  const backend = new Error("backend");
  const refusal = new Error("close");
  const options = { persistent: true } as const;
  const silent = (): void => undefined;
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-parent-"));
  const child = path.join(root, "one");
  const sibling = path.join(root, "two");
  for (const directory of [child, sibling]) fs.mkdirSync(directory);

  ledger.row("a shared parent fails and refuses to close", () => {
    const { closed, fail, native, refusals } = authorWatchHandles();
    const reports: unknown[] = [];
    refusals.set(root, refusal);
    const watch = endWatchWithDirectory(native);
    const handles = [child, sibling].map((directory) => {
      const handle = watch(directory, options, silent);
      handle.on("error", (error) => reports.push(error));
      return handle;
    });
    assert.throws(
      () => fail(root, backend),
      (error: unknown) => error === refusal,
    );
    assert.deepEqual(reports, [backend, backend]);
    for (const handle of handles) handle.close();
    assert.deepEqual(closed, [root, child, sibling]);
  });

  for (const [name, target] of [
    ["the watch", child],
    ["its parent", root],
  ] as const) {
    const opened = target === root ? [root] : [root, child];
    for (const mode of ["report", "throw"] as const)
      ledger.row(`${name} fails while it opens, by a ${mode}`, () => {
        const { closed, open } = authorWatchHandles();
        const reports: unknown[] = [];
        let refuse = true;
        let late!: (error: Error) => void;
        const native = (location: string): DirectoryWatcher => {
          const handle = open(location);
          if (!refuse || location !== target) return handle;
          return {
            close: () => handle.close(),
            on: (_event, report) => {
              late = report;
              if (mode === "throw") throw backend;
              report(backend);
            },
          };
        };
        const watch = endWatchWithDirectory(
          native as unknown as FilesystemWatch,
        );
        assert.throws(
          () => watch(child, options, silent),
          (error: unknown) => error === backend,
          "a failed watch opened",
        );
        assert.deepEqual(closed.splice(0), opened);

        refuse = false;
        const handle = watch(child, options, silent);
        handle.on("error", (error) => reports.push(error));
        late(new Error("late"));
        assert.deepEqual(reports, []);
        assert.deepEqual(closed, []);
        handle.close();
        assert.deepEqual(closed, [root, child]);
      });

    ledger.row(`${name} loses its directory while it opens`, () => {
      const { closed, open } = authorWatchHandles();
      const native = (
        location: string,
        _options: unknown,
        emit: (event: string, filename: string) => void,
      ): DirectoryWatcher => {
        if (location === target)
          emit("rename", path.win32.toNamespacedPath(location));
        return open(location);
      };
      const watch = endWatchWithDirectory(native as unknown as FilesystemWatch);
      assert.throws(() => watch(child, options, silent), { code: "ENOENT" });
      assert.deepEqual(closed, opened);
    });
  }

  ledger.row("a sibling is open when the setup is refused", () => {
    const { closed, fail, open, refusals } = authorWatchHandles();
    const reports: unknown[] = [];
    const native = (location: string): DirectoryWatcher =>
      location === child
        ? { ...open(location), on: (_event, report) => report(backend) }
        : open(location);
    const watch = endWatchWithDirectory(native as unknown as FilesystemWatch);
    watch(sibling, options, silent).on("error", (error) => reports.push(error));
    refusals.set(child, refusal);
    assert.throws(
      () => watch(child, options, silent),
      (error: unknown) => {
        assert.ok(error instanceof AggregateError);
        assert.deepEqual(error.errors, [backend, refusal]);
        return true;
      },
    );
    assert.deepEqual(closed.splice(0), [child]);
    assert.deepEqual(reports, []);
    fail(root, backend);
    assert.deepEqual(reports, [backend]);
    assert.deepEqual(closed, [root, sibling]);
  });
  ledger.throwIfFailed("a failed Windows watch was not released");
}

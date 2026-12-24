import assert from "node:assert/strict";

import type { FilesystemWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/FilesystemWatch";
import { createFilesystemWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/createFilesystemWatch";
import { watchDirectoryThroughFsWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/watchDirectoryThroughFsWatch";

/**
 * Verifies a Windows watch ends once when its directory is removed.
 *
 * Node repeats the removal without end, as a `rename` with the full path of the
 * watched directory, until the watch is closed (nodejs/node#61398). It kept a
 * processor busy, and a watch that took it for an unknown entry stayed deaf
 * after the directory returned (samchon/ttsc#2996).
 *
 * 1. Watch a directory the way Windows does and name an entry, an entry with the
 *    directory's own name, and lost names. All of them are heard.
 * 2. Name the directory by its full path three times: the native watch is closed
 *    once, one error is told and nothing is heard.
 * 3. Let the native watch of another directory fail: its own error is told.
 *
 * @evidence contracts/testing.md#behavioral-verification The production watch and adapter run over an authored native watch, which only delivers what Node is documented to send.
 * @evidence contracts/testing.md#independent-expectations The event's form is the one reported for Node 22 and 24, and one removal is one end.
 * @evidence contracts/testing.md#distinguishing-cases The directory's full path against its bare name, an ordinary entry, lost names and a failure of the system. The unrepaired code hears three renames and closes nothing.
 * @evidence contracts/testing.md#execution-ownership Authored callbacks in process on every platform; no native watch opens and no file is touched.
 */
export function test_windows_watch_ends_once_when_its_directory_is_removed(): void {
  let deliver: (event: string, name: string | null) => void = () =>
    assert.fail("nothing is watched");
  let fail: (error: Error) => void = () => assert.fail("nobody listens");
  let closed = 0;
  const watch = createFilesystemWatch("win32", ((
    _location: string,
    _options: unknown,
    listener: typeof deliver,
  ) => {
    deliver = listener;
    return {
      close: () => {
        closed += 1;
      },
      on: (_event: "error", report: typeof fail) => {
        fail = report;
      },
    };
  }) as unknown as FilesystemWatch);
  const heard: (string | null)[] = [];
  const errors: Error[] = [];
  const open = (location: string): void => {
    watchDirectoryThroughFsWatch(
      location,
      true,
      (_event, name) => heard.push(name),
      watch,
    ).on("error", (error) => errors.push(error));
  };

  // 1.
  open("C:\\sibling\\lib");
  for (const name of ["index.d.ts", "lib", null]) deliver("rename", name);
  assert.deepEqual(heard.splice(0), ["index.d.ts", "lib", null]);
  assert.equal(closed, 0);

  // 2.
  for (let i = 0; i < 3; ++i) deliver("rename", "\\\\?\\C:\\sibling\\lib");
  assert.deepEqual(heard, []);
  assert.equal(closed, 1);
  assert.deepEqual(
    errors.splice(0).map((error) => (error as NodeJS.ErrnoException).code),
    ["ENOENT"],
  );

  // 3.
  open("C:\\sibling\\src");
  const refused = new Error("EPERM");
  fail(refused);
  assert.deepEqual(errors, [refused]);
}

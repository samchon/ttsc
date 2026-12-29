import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import type { DirectoryWatcher } from "../../../../../packages/ttsc/src/launcher/internal/watch/DirectoryWatcher";
import type { FilesystemWatch } from "../../../../../packages/ttsc/src/launcher/internal/watch/FilesystemWatch";
import { endWatchWithDirectory } from "../../../../../packages/ttsc/src/launcher/internal/watch/endWatchWithDirectory";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a Windows watch hears that its own directory was renamed in letter
 * case alone.
 *
 * Only the parent's watch names such a rename. It found the same directory in
 * the place and told nobody, so a package linked from outside the project kept
 * its old name (samchon/ttsc#3689).
 *
 * 1. Watch a directory and a file in it. Let the parent name the directory in
 *    another case: the directory's watch hears the new name once, and the
 *    file's watch hears nothing. Both stay open.
 * 2. Let the parent name it as it is, a neighbor, and a change of its content.
 *    Nothing is heard.
 * 3. Close the watch and name the directory again. Nothing is heard. Remove the
 *    directory of a new watch and name it in another case: that watch ends.
 *
 * @evidence contracts/testing.md#behavioral-verification The production adapter decides over a real directory; the events of the system's watch are authored.
 * @evidence contracts/testing.md#independent-expectations The test names the directory, so the text each watch must hear is known.
 * @evidence contracts/testing.md#distinguishing-cases The same event for a directory's watch, a file's watch, a closed watch and a directory that is gone, and names that differ in nothing or in more than case.
 * @evidence contracts/testing.md#execution-ownership The unit owns its temporary directory and every listener; no native watch starts.
 */
export function test_windows_watch_tells_a_directory_its_new_letter_case(): void {
  const root = TestProject.physicalPath(TestProject.tmpdir("ttsc-own-case-"));
  const directory = path.join(root, "package");
  const file = path.join(directory, "index.ts");
  fs.mkdirSync(directory);
  fs.writeFileSync(file, "");
  const listeners = new Map<string, (event: string, name: string) => void>();
  const native = ((
    location: string,
    _options: unknown,
    listener: (event: string, name: string) => void,
  ): DirectoryWatcher => {
    listeners.set(location, listener);
    return { close: () => undefined, on: () => undefined };
  }) as unknown as FilesystemWatch;
  const watch = endWatchWithDirectory(native);
  const heard: string[] = [];
  const ended: string[] = [];
  const open = (location: string): DirectoryWatcher => {
    const handle = watch(location, { persistent: true }, (event, name) =>
      heard.push(`${path.basename(location)} ${event} ${String(name)}`),
    );
    handle.on("error", () => ended.push(path.basename(location)));
    return handle;
  };
  const tell = (event: string, name: string): void =>
    listeners.get(root)!(event, name);

  // 1.
  const handles = [open(directory), open(file)];
  tell("rename", "Package");
  assert.deepEqual(
    heard.splice(0),
    ["package rename Package"],
    "a directory did not hear its new letter case",
  );
  assert.deepEqual(ended, []);

  // 2.
  tell("rename", "package");
  tell("rename", "packages");
  tell("change", "Package");
  assert.deepEqual(heard, []);

  // 3.
  for (const handle of handles) handle.close();
  tell("rename", "Package");
  assert.deepEqual([heard, ended], [[], []]);
  open(directory);
  fs.rmSync(directory, { recursive: true });
  tell("rename", "Package");
  assert.deepEqual([heard, ended], [[], ["package"]]);
}

import assert from "node:assert/strict";
import path from "node:path";

import { fallbackToolDirectoryLocation } from "../../../../../packages/unplugin/src/core/bridge/fallbackToolDirectoryLocation";

/**
 * Verifies a host finds its private record folder at the next request after a
 * look for it failed.
 *
 * The failure was kept like an answer. A host whose own tool folder cannot be
 * written then had no place for its records until it restarted
 * (samchon/ttsc#3954).
 *
 * 1. Let the look fail twice, then succeed.
 * 2. Ask again for the same root in another spelling, with a look that fails.
 * 3. Ask for another root.
 *
 * @evidence contracts/testing.md#behavioral-verification fallbackToolDirectoryLocation runs with a look that throws or answers as its caller says.
 * @evidence contracts/testing.md#independent-expectations A failure names no folder, so the next request has to look. A folder that was found stays the folder of its root.
 * @evidence contracts/testing.md#distinguishing-cases A repeated failure, a success after it, a kept answer and a second root.
 * @evidence contracts/testing.md#execution-ownership One in-process unit over authored paths of its own. Nothing is written.
 */
export function test_a_failed_look_for_the_private_record_folder_is_repeated(): void {
  const user = path.resolve("/private-record-folder/user");
  const root = path.resolve("/private-record-folder/host");
  const looks: string[] = [];
  /** The folder a request names, and the roots looked for on its behalf. */
  const ask = (host: string, found: boolean) => {
    looks.length = 0;
    const directory = fallbackToolDirectoryLocation(host, (at) => {
      looks.push(at);
      if (!found) throw new Error("no temporary directory");
      return user;
    });
    return { below: directory?.startsWith(user + path.sep), looks: [...looks] };
  };

  const failed = { below: undefined, looks: [root] };
  assert.deepEqual(ask(root, false), failed);
  assert.deepEqual(ask(root, false), failed, "a failure is no answer");
  assert.deepEqual(ask(root, true), { below: true, looks: [root] });
  assert.deepEqual(
    ask(path.join(root, "sub") + path.sep + "..", false),
    { below: true, looks: [] },
    "a found folder is kept",
  );
  const other = path.join(root, "other");
  assert.deepEqual(ask(other, true), { below: true, looks: [other] });
}

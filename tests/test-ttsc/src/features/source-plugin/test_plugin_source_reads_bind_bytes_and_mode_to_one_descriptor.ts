import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { readPluginSourceDigest } from "../../../../../packages/ttsc/src/plugin/internal/source/readPluginSourceDigest";
import { readPluginSourceFile } from "../../../../../packages/ttsc/src/plugin/internal/source/readPluginSourceFile";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies plugin source reads use the opened file's mode and bytes (#3193).
 *
 * 1. Substitute a link after source selection on POSIX.
 * 2. Replace a selected file at open and check the bytes, mode and flags.
 * 3. Refuse a directory and a missing entry. Check descriptor release.
 *
 * @evidence contracts/testing.md#behavioral-verification The digest receives a real directory. A local open records the descriptor and changes the entry just before the native call.
 * @evidence contracts/testing.md#independent-expectations Replacement bytes and the replacement's native mode are known before the read. A final link never qualifies as a selected regular file.
 * @evidence contracts/testing.md#distinguishing-cases An ordinary path read follows the replacement link. Using the old mode, opening twice or retaining a handle changes a separate observation.
 * @evidence contracts/testing.md#execution-ownership Only test-owned entries change. No build, watcher, native pipe or process is involved.
 */
export function test_plugin_source_reads_bind_bytes_and_mode_to_one_descriptor(): void {
  const root = TestProject.tmpdir("ttsc-source-descriptor-");
  const source = path.join(root, "source");
  const file = path.join(source, "main.go");
  const replacement = path.join(root, "replacement");
  fs.mkdirSync(source);
  fs.writeFileSync(file, "old", { mode: 0o600 });
  fs.writeFileSync(replacement, "replacement", { mode: 0o755 });
  if (process.platform !== "win32") {
    let selected = 0;
    assert.throws(
      () =>
        readPluginSourceDigest(source, (entry) => {
          ++selected;
          fs.unlinkSync(entry);
          fs.symlinkSync(replacement, entry);
        }),
      /no longer a regular file/,
      "a replaced link supplied unselected plugin bytes",
    );
    assert.equal(selected, 1);
    assert.equal(readPluginSourceFile(file), undefined);
    fs.unlinkSync(file);
    fs.writeFileSync(file, "old", { mode: 0o600 });
  }
  const mode = fs.statSync(replacement).mode;
  const opens: number[] = [];
  let descriptor = -1;
  const actual = readPluginSourceFile(file, (name, flags) => {
    opens.push(flags);
    fs.renameSync(replacement, name);
    descriptor = fs.openSync(name, flags);
    return descriptor;
  });
  assert.throws(() => fs.fstatSync(descriptor), { code: "EBADF" });
  assert.equal(actual?.bytes.toString(), "replacement");
  assert.equal(actual?.mode, mode);
  assert.deepEqual(opens, [
    fs.constants.O_RDONLY |
      (fs.constants.O_NONBLOCK ?? 0) |
      (fs.constants.O_NOFOLLOW ?? 0),
  ]);

  fs.unlinkSync(file);
  assert.equal(readPluginSourceFile(file), undefined);
  fs.mkdirSync(file);
  assert.equal(readPluginSourceFile(file), undefined);
}

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import type { TtscTransformFilesystemOperations } from "../../../../../packages/unplugin/src/core/transform/filesystem/TtscTransformFilesystemOperations";
import { failedGenerationInputState } from "../../../../../packages/unplugin/src/core/transform/generation/failedGenerationInputState";
import { missingPathProbe } from "../../../../../packages/unplugin/src/core/transform/inputs/missingPathProbe";
import { captureRecoveryTreeDigest } from "../../../../../packages/unplugin/src/core/transform/watch/captureRecoveryTreeDigest";
import { captureWatchInputBaselines } from "../../../../../packages/unplugin/src/core/transform/watch/captureWatchInputBaselines";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies the state of a file, a directory and a missing path is taken from
 * what the system shows, and that nothing stands for what it does not show.
 *
 * These states decide whether a failed build is tried again. A guess for a tree
 * that cannot be followed would keep the old error, or compile without end.
 *
 * 1. Digest a directory of sources, a file in its place, and a directory whose
 *    target cannot be resolved.
 * 2. Compare the states of one directory whose listing changes only in its order,
 *    in a name and in the kind of an entry.
 * 3. Look for a path on a volume that is absent and below a regular file.
 * 4. Read a file that takes the place of a directory between two questions.
 *
 * @evidence contracts/testing.md#behavioral-verification Each reader runs over a real directory, with one operation supplied where a row says so.
 * @evidence contracts/testing.md#independent-expectations Only a directory has a tree. A listing has no order of its own. The nearest existing ancestor of a path on an absent volume does not exist, so its root is all that can be named.
 * @evidence contracts/testing.md#distinguishing-cases The directory listings differ from the first one in one property each, and only the order may be ignored.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. The absent volume uses the Windows path rules on every system.
 */
export function test_unreadable_tree_or_absent_volume_has_no_state(): void {
  const ledger = new TestFailureLedger();
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "source/go.mod": "module unit\n",
      "source/main.go": "package main\n",
      "note.txt": "note\n",
    }),
  );
  const source = path.join(root, "source");
  const note = path.join(root, "note.txt");
  const view = (operations: Partial<TtscTransformFilesystemOperations>) =>
    transformFilesystem(
      createTtscTransformCache({ caseSensitive: () => true, ...operations }),
    );
  const absent = (): never => {
    throw Object.assign(new Error("absent"), { code: "ENOENT" });
  };

  ledger.row("the digest of a tree", () => {
    assert.match(captureRecoveryTreeDigest(source)!, /^[0-9a-f]{64}$/);
    assert.equal(captureRecoveryTreeDigest(note), null, "a file");
    assert.equal(
      captureRecoveryTreeDigest(path.join(root, "absent")),
      null,
      "an absent path",
    );
    assert.equal(
      captureRecoveryTreeDigest(source, view({ realpath: absent })),
      null,
      "a directory without a target",
    );
  });
  ledger.row("the listing of a directory", () => {
    const listed = (change: (entries: fs.Dirent[]) => fs.Dirent[]): string =>
      failedGenerationInputState(
        source,
        view({
          readdir: (directory) =>
            change(
              fs
                .readdirSync(directory, { withFileTypes: true })
                .sort((left, right) => (left.name < right.name ? -1 : 1)),
            ),
        }),
      );
    const first = listed((entries) => entries);
    assert.equal(
      listed((entries) => entries.reverse()),
      first,
    );
    assert.notEqual(
      listed((entries) => entries.slice(1)),
      first,
    );
    assert.notEqual(
      listed((entries) => {
        entries[0]!.isFile = () => false;
        entries[0]!.isDirectory = () => true;
        return entries;
      }),
      first,
    );
  });
  ledger.row("the nearest place of a missing path", () => {
    assert.deepEqual(missingPathProbe(path.join(root, "a", "b.ts")), {
      directory: root,
      name: "a",
    });
    assert.deepEqual(missingPathProbe(path.join(note, "a", "b.ts")), {
      blocker: note,
      directory: root,
      name: "note.txt",
    });
    assert.deepEqual(
      missingPathProbe(
        "Q:\\project\\main.ts",
        view({ platform: "win32", stat: absent }),
      ),
      { directory: "Q:\\", name: "" },
    );
  });
  ledger.row("a file that replaced a directory", () => {
    const directory = fs.statSync(source);
    const observe = (operations: Partial<TtscTransformFilesystemOperations>) =>
      captureWatchInputBaselines([note], view(operations)).get(note)!;
    const replaced = observe({
      stat: (file) => (file === note ? directory : fs.statSync(file)),
    });
    assert.equal(replaced.stat, "directory");
    assert.equal(replaced.graphReadHash, null, "the compiler reads no file");
    assert.equal(replaced.hostHash, observe({}).hostHash, "a host reads it");
  });
  ledger.throwIfFailed("a missing or unreadable path got the wrong state");
}

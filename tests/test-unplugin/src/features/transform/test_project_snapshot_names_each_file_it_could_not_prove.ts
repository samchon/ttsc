import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import { createTtscTransformCache } from "../../../../../packages/unplugin/src/core/transform/cache/createTtscTransformCache";
import { transformFilesystem } from "../../../../../packages/unplugin/src/core/transform/cache/transformFilesystem";
import type { TtscTransformFilesystemOperations } from "../../../../../packages/unplugin/src/core/transform/filesystem/TtscTransformFilesystemOperations";
import { createHostPathIdentityContext } from "../../../../../packages/unplugin/src/core/transform/filesystem/createHostPathIdentityContext";
import { createGenerationProofFailures } from "../../../../../packages/unplugin/src/core/transform/generation/createGenerationProofFailures";
import { projectWalkFailureFingerprint } from "../../../../../packages/unplugin/src/core/transform/generation/projectWalkFailureFingerprint";
import { recordProjectSnapshotFailures } from "../../../../../packages/unplugin/src/core/transform/generation/recordProjectSnapshotFailures";
import { collectProjectInputSnapshot } from "../../../../../packages/unplugin/src/core/transform/project/collectProjectInputSnapshot";
import { TestFailureLedger } from "../../../../utils/src/TestFailureLedger";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a walk of the project names each file and directory that did not
 * hold still, and that a compile which declared its inputs ignores the others.
 *
 * A compile that names its inputs does not depend on a neighbour that an editor
 * is writing. One that names none depends on every file of the walk.
 *
 * 1. Walk a quiet project, and walk it again over the readings of the first walk.
 * 2. Refuse, rewrite or take away one module or its directory during the walk.
 * 3. Compare the failures and the fingerprint for a compile that declared the
 *    module, one that declared another, and one that declared none.
 *
 * @evidence contracts/testing.md#behavioral-verification The walk, the record of its failures and their fingerprint run together over a real project.
 * @evidence contracts/testing.md#independent-expectations The unit moves one path, so that path alone can be named. A module that a compile did not declare is no input of it.
 * @evidence contracts/testing.md#distinguishing-cases The other module stays readable in every row. A file whose key cannot be computed is kept for every compile, because it may be the declared one.
 * @evidence contracts/testing.md#execution-ownership One in-process unit. The file operations are the real ones, except for the one that a row moves.
 */
export function test_project_snapshot_names_each_file_it_could_not_prove(): void {
  const ledger = new TestFailureLedger();
  const root = TestProject.physicalPath(
    TestProject.createProject({
      "src/a.ts": "export const a = 1;\n",
      "src/b.ts": "export const b = 1;\n",
    }),
  );
  const directory = path.join(root, "src");
  const moved = path.join(directory, "b.ts");
  const walk = (
    operations: Partial<TtscTransformFilesystemOperations>,
    observedFiles?: Map<string, { signature: string; hash: string }>,
  ) => {
    const filesystem = transformFilesystem(
      createTtscTransformCache({ caseSensitive: () => true, ...operations }),
    );
    const identities = createHostPathIdentityContext(filesystem);
    const snapshot = collectProjectInputSnapshot(
      root,
      identities,
      filesystem,
      undefined,
      { observedFiles },
    );
    const failures = (declared: string[] | undefined) => {
      const recorded = createGenerationProofFailures();
      recordProjectSnapshotFailures(recorded, {
        before: snapshot,
        declared: declared === undefined ? undefined : new Set(declared),
        identities,
        projectRoot: root,
        snapshot,
      });
      return recorded.entries.map(({ kind, path }) => ({ kind, path }));
    };
    const fingerprint = (declared: string[] | undefined): string =>
      projectWalkFailureFingerprint(
        snapshot,
        declared === undefined ? undefined : new Set(declared),
        root,
        identities,
      );
    return { failures, fingerprint, snapshot };
  };
  const refuse = (code: string): never => {
    throw Object.assign(new Error("refused"), { code });
  };

  const observedFiles = new Map<string, { signature: string; hash: string }>();
  const quiet = walk({}, observedFiles);
  ledger.row("a quiet project", () => {
    assert.equal(quiet.snapshot.complete, true);
    assert.deepEqual(Object.keys(quiet.snapshot.hashes), [
      "src/a.ts",
      "src/b.ts",
    ]);
    assert.deepEqual(quiet.failures(undefined), [
      { kind: "snapshot-incomplete", path: root },
    ]);
  });
  ledger.row("a second walk over the same readings", () => {
    const second = walk({ readFile: () => refuse("EACCES") }, observedFiles);
    assert.equal(second.snapshot.complete, true);
    assert.deepEqual(second.snapshot.hashes, quiet.snapshot.hashes);
    assert.deepEqual(
      second.snapshot.fileSignatures,
      quiet.snapshot.fileSignatures,
    );
  });
  ledger.row("a file with a second name", () => {
    const linked = walk({
      lstat: (file) => {
        const stats = fs.lstatSync(file, { bigint: true });
        if (file === moved) stats.nlink = 2n;
        return stats;
      },
    });
    assert.equal(linked.snapshot.complete, true);
    assert.deepEqual(
      linked.snapshot.notificationUnsafeInputs,
      new Set(["src/b.ts"]),
    );
  });

  const rows: {
    title: string;
    operations: () => Partial<TtscTransformFilesystemOperations>;
    kind: string;
    path: string;
    unstable: string[];
    declaredOnly: boolean;
  }[] = [
    {
      title: "a file that cannot be read",
      operations: () => ({
        readFile: (file) =>
          file === moved ? refuse("EACCES") : fs.readFileSync(file),
      }),
      kind: "file-read-failed",
      path: moved,
      unstable: ["src/b.ts"],
      declaredOnly: true,
    },
    {
      title: "a file that was written while it was read",
      operations: () => {
        let read = false;
        return {
          readFile: (file) => {
            read ||= file === moved;
            return fs.readFileSync(file);
          },
          lstat: (file) => {
            const stats = fs.lstatSync(file, { bigint: true });
            if (read && file === moved) stats.mtimeNs += 1n;
            return stats;
          },
        };
      },
      kind: "file-changed-during-read",
      path: moved,
      unstable: ["src/b.ts"],
      declaredOnly: true,
    },
    {
      title: "a file that is gone and has no key",
      operations: () => ({
        caseSensitive: () => refuse("ETIMEDOUT"),
        realpath: (file) =>
          file === moved ? refuse("ENOENT") : fs.realpathSync.native(file),
      }),
      kind: "file-read-failed",
      path: moved,
      unstable: [],
      declaredOnly: false,
    },
    {
      title: "a directory that changed while it was listed",
      operations: () => {
        let listed = false;
        return {
          readdir: (location) => {
            listed ||= location === directory;
            return fs.readdirSync(location, { withFileTypes: true });
          },
          statBigInt: (location) => {
            const stats = fs.statSync(location, { bigint: true });
            if (listed && location === directory) stats.mtimeNs += 1n;
            return stats;
          },
        };
      },
      kind: "directory-changed-during-walk",
      path: directory,
      unstable: [],
      declaredOnly: false,
    },
    {
      title: "a directory that went away while it was listed",
      operations: () => {
        let listed = false;
        return {
          readdir: (location) => {
            listed ||= location === directory;
            return fs.readdirSync(location, { withFileTypes: true });
          },
          statBigInt: (location) =>
            listed && location === directory
              ? refuse("ENOENT")
              : fs.statSync(location, { bigint: true }),
        };
      },
      kind: "directory-metadata-unavailable",
      path: directory,
      unstable: [],
      declaredOnly: false,
    },
  ];
  for (const { title, operations, declaredOnly, ...expected } of rows)
    ledger.row(title, () => {
      const { failures, fingerprint, snapshot } = walk(operations());
      const named = [{ kind: expected.kind, path: expected.path }];
      assert.equal(snapshot.complete, false);
      assert.equal(snapshot.directoryComplete, declaredOnly);
      assert.deepEqual([...snapshot.unstableFiles], expected.unstable);
      assert.deepEqual(snapshot.walkFailures, named);
      assert.deepEqual(failures(undefined), named);
      assert.deepEqual(failures(["src/b.ts"]), named);
      assert.notEqual(fingerprint(undefined), quiet.fingerprint(undefined));
      assert.notEqual(
        fingerprint(["src/b.ts"]),
        quiet.fingerprint(["src/b.ts"]),
      );
      if (declaredOnly) {
        assert.deepEqual(failures(["src/a.ts"]), [
          { kind: "snapshot-incomplete", path: root },
        ]);
        assert.equal(
          fingerprint(["src/a.ts"]),
          quiet.fingerprint(["src/a.ts"]),
        );
      } else {
        assert.deepEqual(failures(["src/a.ts"]), named);
        assert.notEqual(
          fingerprint(["src/a.ts"]),
          quiet.fingerprint(["src/a.ts"]),
        );
      }
    });

  ledger.row("a membership event without a path", () => {
    const recorded = createGenerationProofFailures();
    recordProjectSnapshotFailures(recorded, {
      before: quiet.snapshot,
      declared: undefined,
      identities: createHostPathIdentityContext(),
      projectRoot: root,
      snapshot: quiet.snapshot,
      tracker: {
        changes: new Set(),
        changesOmitted: false,
        close: () => undefined,
        failed: false,
        membershipChanged: true,
      },
    });
    assert.deepEqual(recorded.entries, [
      { domain: "project", kind: "project-membership-event", path: root },
    ]);
  });
  ledger.throwIfFailed("a project walk named the wrong paths");
}

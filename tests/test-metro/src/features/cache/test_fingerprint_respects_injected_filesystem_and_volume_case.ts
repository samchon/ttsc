import { TestFailureLedger, TestProject } from "@ttsc/testing";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  computeProjectFingerprint,
  createSnapshotRecorder,
  prepareSnapshot,
  readSnapshotState,
  resolveProjectView,
} from "../../../../../packages/metro/src/core/fingerprint";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";

/**
 * Verifies fingerprint discovery respects the injected filesystem view instead
 * of host `fs.existsSync`, and snapshot keys normalize volume-root case.
 *
 * 1. Reference a sibling project whose config exists on disk, then hide it in the
 *    injected `inputFilesystem.exists` and assert the fingerprint skips walking
 *    that sibling.
 * 2. On Windows, record the same external project under both drive-letter cases
 *    and require one write, and fail a snapshot under one drive-letter case and
 *    require `readSnapshotState` to refuse the other case too.
 *
 * @evidence contracts/testing.md#behavioral-verification Exercises `computeProjectFingerprint`, `createSnapshotRecorder`, and `readSnapshotState` with an injected filesystem view and counted writes.
 * @evidence contracts/testing.md#independent-expectations A hidden referenced project must not be walked by `inputFilesystem.readdir`, and one physical project must produce one write regardless of Windows drive-letter case.
 * @evidence contracts/testing.md#distinguishing-cases Contrasts visible versus hidden referenced configs through `inputFilesystem.exists`, and matching versus alternate volume-root casing on Windows.
 * @evidence contracts/testing.md#execution-ownership Pure in-process unit over temporary directories owned by `TestProject`; starts no compiler or Metro host.
 */
export function test_fingerprint_respects_injected_filesystem_and_volume_case(): void {
  const ledger = new TestFailureLedger();

  ledger.row(
    "injected inputFilesystem controls referenced config existence",
    () => {
      const repo = fs.realpathSync.native(
        TestProject.tmpdir("ttsc-metro-injected-fs-"),
      );
      const app = path.join(repo, "app");
      const lib = path.join(repo, "lib");
      TestProject.writeFiles(repo, {
        "app/tsconfig.json": JSON.stringify({
          files: [],
          references: [{ path: "../lib" }],
        }),
        "app/src/index.ts": "export const app = 1;\n",
        "lib/tsconfig.json": JSON.stringify({ include: ["src"] }),
        "lib/src/helper.ts": "export const helper = 2;\n",
      });
      prepareSnapshot(app);
      const libConfig = path.join(lib, "tsconfig.json");
      const walkedDirs: string[] = [];
      const key = computeProjectFingerprint({
        projectRoot: app,
        inputFilesystem: {
          ...DEFAULT_FILESYSTEM_OPERATIONS,
          exists: (file) =>
            path.resolve(file) === libConfig
              ? false
              : DEFAULT_FILESYSTEM_OPERATIONS.exists(file),
          readdir: (directory) => {
            walkedDirs.push(path.resolve(directory));
            return DEFAULT_FILESYSTEM_OPERATIONS.readdir(directory);
          },
        },
      });
      assert.match(key, /^[a-f0-9]{64}$/);
      assert.equal(
        walkedDirs.some(
          (dir) => dir === lib || dir.startsWith(`${lib}${path.sep}`),
        ),
        false,
        "a referenced config hidden by inputFilesystem.exists must not be walked",
      );
    },
  );

  if (process.platform === "win32") {
    const flipDrive = (file: string): string =>
      file[0] === file[0]!.toUpperCase()
        ? file[0]!.toLowerCase() + file.slice(1)
        : file[0]!.toUpperCase() + file.slice(1);

    ledger.row("recorder deduplicates Windows drive-letter case", () => {
      const repo = fs.realpathSync.native(
        TestProject.tmpdir("ttsc-metro-drive-recorder-"),
      );
      const app = path.join(repo, "app");
      const ext = path.join(repo, "ext");
      TestProject.writeFiles(repo, {
        "app/tsconfig.json": '{"include":["src"]}',
        "app/src/index.ts": "export const app = 1;\n",
        "ext/tsconfig.json": '{"include":["src"]}',
        "ext/src/index.ts": "export const ext = 1;\n",
      });
      const runId = prepareSnapshot(app);
      computeProjectFingerprint({ projectRoot: app, runId });
      let writes = 0;
      const recorder = createSnapshotRecorder(runId, {
        mkdirSync: fs.mkdirSync,
        renameSync: fs.renameSync,
        rmSync: fs.rmSync,
        writeFileSync: ((...args: Parameters<typeof fs.writeFileSync>) => {
          writes += 1;
          fs.writeFileSync(...args);
        }) as typeof fs.writeFileSync,
      });
      const first = resolveProjectView({
        filename: path.join(ext, "src", "index.ts"),
        projectRoot: app,
      });
      recorder.record({ project: first });
      recorder.record({
        project: { ...first, tsconfig: flipDrive(first.tsconfig) },
      });
      assert.equal(
        writes,
        1,
        "two drive-letter spellings of one project must flush once",
      );
    });

    ledger.row("unhealthySnapshots follows Windows drive-letter case", () => {
      const root = fs.realpathSync.native(
        TestProject.tmpdir("ttsc-metro-drive-unhealthy-"),
      );
      TestProject.writeFiles(root, {
        "tsconfig.json": '{"include":["src"]}',
        "src/app.ts": "export const a = 1;\n",
      });
      prepareSnapshot(root);
      const refuse = (): never => {
        throw Object.assign(new Error("read-only"), { code: "EROFS" });
      };
      const failed = prepareSnapshot(root, {
        mkdirSync: refuse,
        renameSync: refuse,
        rmSync: () => undefined,
        writeFileSync: refuse,
      });
      assert.match(failed, /^nonce:/);
      assert.equal(
        readSnapshotState(flipDrive(root)),
        undefined,
        "alternate drive-letter spelling must still see the unhealthy state",
      );
      prepareSnapshot(flipDrive(root));
      assert.notEqual(
        readSnapshotState(root),
        undefined,
        "compaction under alternate drive-letter spelling must clear unhealthy state",
      );
    });
  }

  ledger.throwIfFailed("metro fingerprint filesystem and volume-case rules");
}

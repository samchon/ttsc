import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";

import {
  computeProjectFingerprint,
  prepareSnapshot,
} from "../../../../../packages/metro/src/core/fingerprint";
import { DEFAULT_FILESYSTEM_OPERATIONS } from "../../../../../packages/unplugin/src/core/transform/filesystem/DEFAULT_FILESYSTEM_OPERATIONS";
import { TestProject } from "../../../../utils/src/TestProject";

/**
 * Verifies a static key is withdrawn when one of its observations fails, and
 * kept when a config names a project that is not there.
 *
 * Metro reuses every result below an equal key. An observation that missed a
 * directory, or saw one file in two states, can repeat itself exactly, so
 * comparing the two observations does not find the fault.
 *
 * 1. Key a project whose config references an absent one. Add the referenced
 *    project and remove it again.
 * 2. Refuse the listing of the root in both observations.
 * 3. Add a config after each observation asked for it and before it lists the
 *    members, and remove it before the next one.
 *
 * @evidence contracts/testing.md#behavioral-verification The real fingerprint runs over a real project. The supplied operations delegate to the native filesystem and act at two listings.
 * @evidence contracts/testing.md#independent-expectations A digest is 64 hexadecimal digits and a withdrawn key starts with "nonce:". Each fault is authored to be the same in both observations.
 * @evidence contracts/testing.md#distinguishing-cases An absent reference keeps a reusable key and an unreadable directory does not. After each fault the undisturbed key is the first one again.
 * @evidence contracts/testing.md#execution-ownership TestProject owns the project; no transformer, worker or Metro host runs.
 */
export function test_cache_key_is_withdrawn_when_a_project_cannot_be_observed(): void {
  const workspace = TestProject.physicalPath(
    TestProject.tmpdir("metro-key-withdrawn-"),
  );
  const projectRoot = path.join(workspace, "app");
  TestProject.writeFiles(workspace, {
    "app/tsconfig.json": JSON.stringify({
      compilerOptions: { resolveJsonModule: true },
      include: ["src/*.ts", "src/*.json"],
      references: [{ path: "../gone" }],
    }),
    "app/src/a.ts": "export const a = 1;",
  });
  prepareSnapshot(projectRoot);
  const key = (
    mapping: () => void = () => undefined,
    walking: () => void = () => undefined,
  ): string =>
    computeProjectFingerprint({
      projectRoot,
      projectDiscoveryFilesystem: {
        readdir(directory) {
          if (directory === projectRoot) mapping();
          return fs.readdirSync(directory, { withFileTypes: true });
        },
        realpath: fs.realpathSync.native,
        stat: fs.statSync,
      },
      inputFilesystem: {
        ...DEFAULT_FILESYSTEM_OPERATIONS,
        readdir(directory) {
          if (directory === projectRoot) walking();
          return DEFAULT_FILESYSTEM_OPERATIONS.readdir(directory);
        },
      },
    });

  const initial = key();
  assert.match(initial, /^[a-f0-9]{64}$/, "an absent reference adds nothing");
  TestProject.writeFiles(workspace, {
    "gone/tsconfig.json": '{"include":["."]}',
    "gone/index.ts": "export {};",
  });
  assert.match(key(), /^[a-f0-9]{64}$/);
  assert.notEqual(key(), initial, "the referenced project appeared");
  fs.rmSync(path.join(workspace, "gone"), { recursive: true });
  assert.equal(key(), initial);

  const refused = key(undefined, () => {
    throw Object.assign(new Error("refused"), { code: "EACCES" });
  });
  assert.match(refused, /^nonce:/, "a directory could not be listed");
  assert.equal(key(), initial);

  const late = path.join(projectRoot, "src", "tsconfig.json");
  const torn = key(
    () => fs.rmSync(late, { force: true }),
    () => fs.writeFileSync(late, "{}"),
  );
  assert.match(torn, /^nonce:/, "one file was absent and a member at once");
  fs.rmSync(late);
  assert.equal(key(), initial);
}
